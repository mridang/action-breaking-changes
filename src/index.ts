/**
 * @file The action's main logic: reads the action inputs, downloads the docs of
 * a pull request's base and head commits, and compares them with breakdance.
 */
import os from 'node:os';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { getInput, info, notice, setFailed, warning } from '@actions/core';
import { context } from '@actions/github';
import { downloadDocumentation } from './documentation.js';
import { checkBreakingChanges, installBreakdance } from './breakdance.js';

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
 * Reads the 'language' input and checks that breakdance supports it.
 * @returns The language to compare.
 * @throws {Error} If the input is missing or names an unsupported language.
 * @example
 * ```ts
 * const language = readLanguage();
 * ```
 */
function readLanguage(): Language {
  const language = getInput('language', { required: true }).trim();
  if (!isLanguage(language)) {
    throw new Error(
      `Unsupported language "${language}". Use one of: ${LANGUAGES.join(', ')}.`,
    );
  }
  return language;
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
 * Runs the action: compares the docs of a pull request's base and head commits.
 * Events other than `pull_request` are skipped with a notice.
 * @returns A promise that resolves once the outcome is reported.
 * @example
 * ```ts
 * await run();
 * ```
 */
export async function run(): Promise<void> {
  try {
    const language = readLanguage();
    if (context.eventName !== 'pull_request') {
      notice(
        `The event "${context.eventName}" is not a pull request, so there is nothing to compare.`,
      );
      return;
    }
    const { headSha, baseSha } = readPullRequestShas(
      context.payload.pull_request,
    );
    const workDir = path.join(
      process.env.RUNNER_TEMP ?? os.tmpdir(),
      'breaking-changes',
    );
    await mkdir(workDir, { recursive: true });
    const documentation = await downloadDocumentation({
      token: getInput('github-token', { required: true }),
      owner: context.repo.owner,
      repo: context.repo.repo,
      workflow: getInput('workflow') || 'docs.yml',
      headSha,
      baseSha,
      workDir,
    });
    if (documentation.base === null) {
      warning(
        `No docs artifact for the base commit ${baseSha} was found, so nothing was compared.`,
      );
      return;
    }
    const subfolder = getInput('path') || '.';
    const binary = await installBreakdance(
      getInput('breakdance-version') || '1.5.3',
      workDir,
    );
    const exitCode = await checkBreakingChanges({
      binary,
      language,
      base: path.join(documentation.base, subfolder),
      head: path.join(documentation.head, subfolder),
      workDir,
    });
    reportOutcome(exitCode);
  } catch (error) {
    setFailed(error instanceof Error ? error.message : String(error));
  }
}
