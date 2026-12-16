/**
 * @file The action's main logic: reads the action inputs, downloads the docs of
 * a pull request's base and head commits, and compares them with breakdance.
 */
import os from 'node:os';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  getInput,
  info,
  notice,
  setFailed,
  summary,
  warning,
} from '@actions/core';
import { context, getOctokit } from '@actions/github';
import { downloadDocumentation } from './documentation.js';
import {
  checkBreakingChanges,
  installBreakdance,
  readFindings,
  supportsRepoFiles,
  supportsRepoFilesBase,
} from './breakdance.js';
import { SummaryFormatter } from './formatter/summary-formatter.js';
import type { Finding } from './formatter/summary-formatter.js';

/** @public Documented because ActionSteps refers to it. */
export type { Finding } from './formatter/summary-formatter.js';

/** @public Documented because ActionSteps refers to it. */
export type { CheckRequest } from './breakdance.js';
/** @public Documented because ActionSteps refers to them. */
export type {
  DocumentationRequest,
  DownloadedDocumentation,
} from './documentation.js';
import type {
  DownloadedDocumentation,
  DocumentationRequest,
} from './documentation.js';
import type { CheckRequest } from './breakdance.js';

/** The languages breakdance can compare, in the order the docs list them. */
const LANGUAGES = [
  'java',
  'dotnet',
  'php',
  'python',
  'ruby',
  'typescript',
  'go',
  'rust',
  'swift',
  'dart',
] as const;

/** A language that breakdance can compare. */
type Language = (typeof LANGUAGES)[number];

/** The breakdance release installed when the `breakdance-version` input is empty. */
const DEFAULT_BREAKDANCE_VERSION = '1.8.14';

/** The breakdance language for each repository language that GitHub reports. */
const REPOSITORY_LANGUAGES = new Map<string, Language>([
  ['Java', 'java'],
  ['C#', 'dotnet'],
  ['PHP', 'php'],
  ['Python', 'python'],
  ['Ruby', 'ruby'],
  ['TypeScript', 'typescript'],
  ['Go', 'go'],
  ['Rust', 'rust'],
  ['Swift', 'swift'],
  ['Dart', 'dart'],
]);

/** The parts of the GitHub context that the action reads. */
export interface ActionContext {
  /** The name of the event that started the workflow run. */
  eventName: string;
  /** The event payload. */
  payload: { pull_request?: unknown; repository?: unknown };
  /** The repository that the workflow run belongs to. */
  repo: { owner: string; repo: string };
}

/** The steps that `run` calls. Tests replace them with fakes. */
export interface ActionSteps {
  /** Downloads the docs of the base and head commits. */
  downloadDocumentation: (
    request: DocumentationRequest,
  ) => Promise<DownloadedDocumentation>;
  /** Installs the breakdance binary and returns its path. */
  installBreakdance: (version: string, workDir: string) => Promise<string>;
  /** Imports both folders and returns the exit code of `ir check`. */
  checkBreakingChanges: (request: CheckRequest) => Promise<number>;
  /** Reads the findings that the check wrote. Left out, the file is read. */
  readFindings?: (workDir: string) => Promise<Finding[]>;
  /**
   * Lists the files in the repository at a commit. Left out, the GitHub git
   * tree is read.
   */
  listFiles?: (
    request: FileListRequest,
  ) => Promise<ReadonlySet<string> | undefined>;
}

/** The repository and commit whose files are listed. */
export interface FileListRequest {
  /** The token that reads the repository. */
  token: string;
  /** The owner of the repository. */
  owner: string;
  /** The name of the repository. */
  repo: string;
  /** The commit whose tree is read. */
  sha: string;
}

/** The steps that the action uses when it runs. */
const DEFAULT_STEPS: ActionSteps = {
  downloadDocumentation,
  installBreakdance,
  checkBreakingChanges,
  readFindings,
  listFiles: listRepositoryFiles,
};

/**
 * Reads the paths of the files in a git tree response. A truncated tree is not
 * complete, so it gives no set.
 * @param tree - The response of the git tree API.
 * @returns The paths of the files, or `undefined` when the tree is truncated.
 * @example
 * ```ts
 * const files = filesFromTree({ truncated: false, tree: [{ path: 'a.ts', type: 'blob' }] });
 * ```
 */
export function filesFromTree(tree: {
  truncated: boolean;
  tree: { path?: string; type?: string }[];
}): ReadonlySet<string> | undefined {
  if (tree.truncated) {
    return undefined;
  }
  return new Set(
    tree.tree.flatMap((entry) =>
      entry.type === 'blob' && entry.path !== undefined ? [entry.path] : [],
    ),
  );
}

/**
 * Lists the files at a commit with the GitHub git tree API. A failed call gives
 * no set, so the summary keeps every link.
 * @param request - The token, the repository and the commit.
 * @returns The paths of the files, or `undefined` when they cannot be listed.
 * @example
 * ```ts
 * const files = await listRepositoryFiles({ token, owner, repo, sha: headSha });
 * ```
 */
export async function listRepositoryFiles(
  request: FileListRequest,
): Promise<ReadonlySet<string> | undefined> {
  try {
    const { data } = await getOctokit(request.token).rest.git.getTree({
      owner: request.owner,
      repo: request.repo,
      tree_sha: request.sha,
      recursive: 'true',
    });
    return filesFromTree(data);
  } catch (error) {
    info(
      `Could not list the files at ${request.sha}, so every link is kept: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

/**
 * Tells whether a value is an instance of the GitHub context class.
 * @param value - The value to check.
 * @returns True when the value was built by the context class.
 * @example
 * ```ts
 * const ok = isContext(createContext()); // true
 * ```
 */
function isContext(value: unknown): value is ActionContext {
  return value instanceof context.constructor;
}

/**
 * Builds a fresh GitHub context, which re-reads the workflow environment.
 * @returns A new context.
 * @throws {TypeError} If the context class cannot be constructed.
 * @example
 * ```ts
 * const ghContext = createContext();
 * ```
 */
function createContext(): ActionContext {
  const created: unknown = Reflect.construct(context.constructor, []);
  if (!isContext(created)) {
    throw new TypeError('Could not create the GitHub context.');
  }
  return created;
}

/**
 * Tells whether a value is one of the languages breakdance can compare.
 * @param value - The value to check.
 * @returns True when the value is a supported language.
 * @example
 * ```ts
 * const ok = isLanguage('typescript'); // true
 * ```
 */
function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}

/**
 * Finds the breakdance language for the repository's main language.
 * @param repository - The `repository` object of the event payload.
 * @returns The language, or `undefined` when breakdance has none for it.
 * @example
 * ```ts
 * const language = detectLanguage({ language: 'TypeScript' }); // 'typescript'
 * ```
 */
function detectLanguage(repository: unknown): Language | undefined {
  const reported = reportedLanguage(repository);
  return reported === undefined
    ? undefined
    : REPOSITORY_LANGUAGES.get(reported);
}

/**
 * Reads the main language that GitHub reports for the repository.
 * @param repository - The `repository` object of the event payload.
 * @returns The language name, or `undefined` when the payload has none.
 * @example
 * ```ts
 * const reported = reportedLanguage({ language: 'Scala' }); // 'Scala'
 * ```
 */
function reportedLanguage(repository: unknown): string | undefined {
  if (
    typeof repository !== 'object' ||
    repository === null ||
    !('language' in repository) ||
    typeof repository.language !== 'string'
  ) {
    return undefined;
  }
  return repository.language;
}

/**
 * Reads the 'language' input, or detects the language from the repository when
 * the input is empty.
 * @param repository - The `repository` object of the event payload.
 * @returns The language to compare.
 * @throws {Error} If the input names an unsupported language, or it is empty
 * and the repository's language cannot be used.
 * @example
 * ```ts
 * const language = readLanguage(context.payload.repository);
 * ```
 */
function readLanguage(repository: unknown): Language {
  const input = getInput('language').trim();
  const supported = `Use one of: ${LANGUAGES.join(', ')}.`;
  if (input === '') {
    const detected = detectLanguage(repository);
    if (detected === undefined) {
      const reported = reportedLanguage(repository);
      throw new Error(
        reported === undefined
          ? `Could not detect the language of this repository. Set the "language" input. ${supported}`
          : `Could not detect a supported language: GitHub reports this repository as ${reported}, which may not be supported. Set the "language" input if the documented code is in another language. ${supported}`,
      );
    }
    return detected;
  }
  if (!isLanguage(input)) {
    throw new Error(`Unsupported language "${input}". ${supported}`);
  }
  return input;
}

/** The commits a pull request event compares. */
interface PullRequestShas {
  /** The commit at the tip of the pull request's head branch. */
  headSha: string;
  /** The commit the pull request is based on. */
  baseSha: string;
}

/**
 * Reads the sha from one commit object of the pull request payload.
 * @param commit - The `head` or `base` object of the pull request.
 * @returns The commit sha, or `undefined` when the object has none.
 * @example
 * ```ts
 * const headSha = commitShaOf(context.payload.pull_request.head);
 * ```
 */
function commitShaOf(commit: unknown): string | undefined {
  if (typeof commit !== 'object' || commit === null || !('sha' in commit)) {
    return undefined;
  }
  return typeof commit.sha === 'string' ? commit.sha : undefined;
}

/**
 * Reads the head and base commits from the pull request payload.
 * @param payload - The `pull_request` object of the event payload.
 * @returns The head and base commits.
 * @throws {TypeError} If either commit is missing from the payload.
 * @example
 * ```ts
 * const { headSha, baseSha } = readPullRequestShas(context.payload.pull_request);
 * ```
 */
function readPullRequestShas(payload: unknown): PullRequestShas {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('head' in payload) ||
    !('base' in payload)
  ) {
    throw new TypeError('The pull request payload has no head or base commit.');
  }
  const headSha = commitShaOf(payload.head);
  const baseSha = commitShaOf(payload.base);
  if (headSha === undefined || baseSha === undefined) {
    throw new TypeError('The pull request payload has no head or base commit.');
  }
  return { headSha, baseSha };
}

/**
 * Reports the exit code of `ir check` as the action's outcome.
 * @param exitCode - The exit code that breakdance returned.
 * @example
 * ```ts
 * reportOutcome(1); // Fails the step with 'Breaking change found.'
 * ```
 */
function reportOutcome(exitCode: number): void {
  if (exitCode === 0) {
    info('No breaking changes found.');
    return;
  }
  if (exitCode === 1) {
    setFailed('Breaking change found.');
    return;
  }
  setFailed('The check could not run.');
}

/**
 * Writes the job summary. A failure is only a warning, so it never changes the
 * outcome of the check.
 * @param steps - The steps that read the findings.
 * @param workDir - The folder the check ran in.
 * @param language - The language that was compared.
 * @param repository - The repository that the file links point into.
 * @param shas - The head and base commits that the file links point at.
 * @param files - The files in the repository at the head and base commits, or
 * undefined when they could not be listed.
 * @returns A promise that resolves once the summary is written or skipped.
 * @example
 * ```ts
 * await writeSummary(steps, workDir, 'go', ghCtx.repo, shas, files);
 * ```
 */
async function writeSummary(
  steps: ActionSteps,
  workDir: string,
  language: Language,
  repository: ActionContext['repo'],
  shas: PullRequestShas,
  files: {
    head: ReadonlySet<string> | undefined;
    base: ReadonlySet<string> | undefined;
  },
): Promise<void> {
  try {
    const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com';
    const report = new SummaryFormatter().format(
      await (steps.readFindings ?? readFindings)(workDir),
      {
        repoUrl: `${server}/${repository.owner}/${repository.repo}`,
        sha: shas.headSha,
        baseSha: shas.baseSha,
        language,
        ...(files.head === undefined ? {} : { files: files.head }),
        ...(files.base === undefined ? {} : { baseFiles: files.base }),
      },
    );
    info('Summary content:');
    info(report);
    await summary.addRaw(report).write();
  } catch (error) {
    warning(
      `Could not write the job summary: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Runs the action: compares the docs of a pull request's base and head commits.
 * Events other than `pull_request` are skipped with a notice.
 * @param ghCtx - The GitHub context, defaults to a new context that reads the
 * workflow environment.
 * @param steps - The steps that download, install and check. Defaults to the
 * real implementations.
 * @returns A promise that resolves once the outcome is reported.
 * @example
 * ```ts
 * await run();
 * ```
 */
export async function run(
  ghCtx: ActionContext = createContext(),
  steps: ActionSteps = DEFAULT_STEPS,
): Promise<void> {
  try {
    if (ghCtx.eventName !== 'pull_request') {
      notice(
        `The event "${ghCtx.eventName}" is not a pull request, so there is nothing to compare.`,
      );
      return;
    }
    const language = readLanguage(ghCtx.payload.repository);
    const { headSha, baseSha } = readPullRequestShas(
      ghCtx.payload.pull_request,
    );
    const workDir = path.join(
      process.env.RUNNER_TEMP ?? os.tmpdir(),
      'breaking-changes',
    );
    await mkdir(workDir, { recursive: true });
    const token = getInput('github-token', { required: true });
    const documentation = await steps.downloadDocumentation({
      token,
      owner: ghCtx.repo.owner,
      repo: ghCtx.repo.repo,
      workflow: getInput('workflow') || 'docs.yml',
      headSha,
      baseSha,
      workDir,
    });
    if (documentation.base === null) {
      const message = `No docs artifact was found for the base commit ${baseSha} or for any of its nearest ancestors, so nothing was compared and this check proves nothing. Make sure the ${getInput('workflow') || 'docs.yml'} workflow runs on pushes to the base branch and uploads docs-<sha>. This is expected only for the pull request that adds the docs workflow.`;
      warning(message);
      await summary
        .addRaw(`> **Warning:** ${message}\n`)
        .write()
        .catch(() => undefined);
      return;
    }
    const comparedSha = documentation.baseDocsSha ?? baseSha;
    if (comparedSha !== baseSha) {
      notice(
        `The base commit ${baseSha} has no docs artifact, so the docs of its ancestor ${comparedSha} were compared instead. Changes merged between the two may be reported again.`,
      );
    }
    const subfolder = getInput('path') || '.';
    const sourceRoot = getInput('source-root');
    const version =
      getInput('breakdance-version') || DEFAULT_BREAKDANCE_VERSION;
    const binary = await steps.installBreakdance(version, workDir);
    const files = await (steps.listFiles ?? listRepositoryFiles)({
      token,
      owner: ghCtx.repo.owner,
      repo: ghCtx.repo.repo,
      sha: headSha,
    });
    const baseFiles = await (steps.listFiles ?? listRepositoryFiles)({
      token,
      owner: ghCtx.repo.owner,
      repo: ghCtx.repo.repo,
      sha: comparedSha,
    });
    const exitCode = await steps.checkBreakingChanges({
      binary,
      language,
      base: path.join(documentation.base, subfolder),
      head: path.join(documentation.head, subfolder),
      workDir,
      ...(sourceRoot === '' ? {} : { sourceRoot }),
      ...(files === undefined || !supportsRepoFiles(version)
        ? {}
        : { repoFiles: files }),
      ...(baseFiles === undefined || !supportsRepoFilesBase(version)
        ? {}
        : { repoFilesBase: baseFiles }),
    });
    reportOutcome(exitCode);
    if (exitCode === 0 || exitCode === 1) {
      await writeSummary(
        steps,
        workDir,
        language,
        ghCtx.repo,
        { headSha, baseSha: comparedSha },
        { head: files, base: baseFiles },
      );
    }
  } catch (error) {
    setFailed(error instanceof Error ? error.message : String(error));
  }
}
