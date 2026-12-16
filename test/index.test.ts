/**
 * @file Tests for the action's main logic. The inputs come from the environment
 * as the runner sets them, and the download and breakdance steps are replaced
 * with fakes passed to `run`. Outcomes are read from the workflow commands
 * written to stdout.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
// noinspection ES6PreferShortImport
import { filesFromTree, run } from '../src/index.js';
import { PREBUILT_VERSION } from '../src/binary/install-breakdance.js';
import { withEnvVariables } from './helpers/with-env-variables.js';
import { withTemporaryDir } from './helpers/with-temporary-dir.js';
import type { ActionContext, ActionSteps } from '../src/index.js';
import type { Finding } from '../src/formatter/summary-formatter.js';

/** The head and base commits of the pull request in every test. */
const PULL_REQUEST = {
  head: { sha: 'headsha' },
  base: { sha: 'basesha' },
};

/** The exit code the process had before the test ran. */
const originalExitCode = process.exitCode;

/** `core.summary` keeps the first path it sees, so every test shares one file. */
const summaryDir = mkdtempSync(path.join(os.tmpdir(), 'summary-'));
const summaryFile = path.join(summaryDir, 'summary.md');

/**
 * Builds a GitHub context for an event.
 * @param eventName - The name of the event.
 * @param payload - The event payload.
 * @returns The context that `run` reads.
 * @example
 * ```ts
 * const ghContext = buildContext('push', {});
 * ```
 */
function buildContext(
  eventName: string,
  payload?: Record<string, unknown>,
): ActionContext {
  return {
    eventName,
    payload: payload ?? { pull_request: PULL_REQUEST },
    repo: { owner: 'octo', repo: 'action' },
  };
}

/**
 * Drops one input from the default inputs, so the action sees it as unset.
 * @param name - The input to drop.
 * @returns The default inputs without that input.
 * @example
 * ```ts
 * const inputs = withoutInput('language');
 * ```
 */
function withoutInput(name: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(DEFAULT_INPUTS).filter(([key]) => key !== name),
  );
}

/**
 * Builds the fake steps that replace the download, install and check calls.
 * @param overrides - The steps to replace.
 * @returns The fake steps.
 * @example
 * ```ts
 * const steps = buildSteps({ checkBreakingChanges: async () => 1 });
 * ```
 */
function buildSteps(overrides: Partial<ActionSteps> = {}): ActionSteps {
  return {
    downloadDocumentation: jest.fn<ActionSteps['downloadDocumentation']>(
      async () => ({ base: '/docs/base', head: '/docs/head' }),
    ),
    installBreakdance: jest.fn<ActionSteps['installBreakdance']>(
      async () => '/bin/breakdance',
    ),
    checkBreakingChanges: jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    ),
    readFindings: jest.fn<NonNullable<ActionSteps['readFindings']>>(
      async () => [],
    ),
    listFiles: jest.fn<NonNullable<ActionSteps['listFiles']>>(
      async () => undefined,
    ),
    ...overrides,
  };
}

/**
 * Runs the action with the given inputs, and captures what it writes to stdout.
 * @param inputs - The action inputs, keyed by their names in the workflow.
 * @param steps - The fake steps to run with.
 * @param ghContext - The GitHub context to run with.
 * @returns The text that the action wrote to stdout.
 * @example
 * ```ts
 * const output = await runAction({ language: 'typescript' }, buildSteps());
 * ```
 */
async function runAction(
  inputs: Record<string, string>,
  steps: ActionSteps,
  ghContext: ActionContext = buildContext('pull_request'),
): Promise<string> {
  const chunks: string[] = [];
  const stdoutSpy = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array): boolean => {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
      );
      return true;
    });

  try {
    await withTemporaryDir(async ({ tmp }) =>
      withEnvVariables(
        {
          ...Object.fromEntries(
            Object.entries(inputs).map(([key, value]) => [
              `INPUT_${key.replaceAll(' ', '_').toUpperCase()}`,
              value,
            ]),
          ),
          RUNNER_TEMP: tmp,
          GITHUB_STEP_SUMMARY: summaryFile,
        },
        async () => run(ghContext, steps),
      )(),
    )();
  } finally {
    stdoutSpy.mockRestore();
  }
  return chunks.join('');
}

/**
 * Builds a finding in the head commit's source, at line 3.
 * @param file - The file that declares the symbol.
 * @returns The finding.
 * @example
 * ```ts
 * const finding = summaryFinding('src/index.ts');
 * ```
 */
function summaryFinding(file: string): Finding {
  return {
    severity: 'breaking',
    change: 'declaration.removed',
    modifier: null,
    namespace: 'octo',
    symbol: 'octo.f',
    file,
    line: 3,
    message: 'The function f was removed.',
  };
}

/** The inputs that every test starts from. */
const DEFAULT_INPUTS = {
  language: 'typescript',
  'github-token': 'token',
  workflow: 'docs.yml',
  path: '.',
  'breakdance-version': '1.8.14',
};

beforeEach(() => {
  writeFileSync(summaryFile, '');
  process.exitCode = originalExitCode;
});

afterEach(() => {
  process.exitCode = originalExitCode;
  jest.clearAllMocks();
});

afterAll(() => {
  rmSync(summaryDir, { recursive: true, force: true });
});

describe('run', () => {
  test.each([0, 1])(
    'writes the job summary when breakdance exits %i',
    async (exitCode) => {
      await runAction(
        DEFAULT_INPUTS,
        buildSteps({ checkBreakingChanges: async () => exitCode }),
      );

      expect(readFileSync(summaryFile, 'utf8')).toContain(
        'No breaking changes',
      );
    },
  );

  test.each([
    [0, 'No breaking changes found.'],
    [1, '::error::Breaking change found.'],
  ])(
    'keeps the outcome for exit %i when the summary cannot be written',
    async (exitCode, outcome) => {
      const output = await runAction(
        DEFAULT_INPUTS,
        buildSteps({
          checkBreakingChanges: async () => exitCode,
          readFindings: async () => {
            throw new Error('no findings file');
          },
        }),
      );

      expect(output).toContain(outcome);
      expect(output).toContain(
        '::warning::Could not write the job summary: no findings file',
      );
    },
  );

  test('writes no job summary when the check could not run', async () => {
    await runAction(
      DEFAULT_INPUTS,
      buildSteps({ checkBreakingChanges: async () => 2 }),
    );

    expect(readFileSync(summaryFile, 'utf8')).toBe('');
  });

  test('reports no breaking changes when breakdance exits 0', async () => {
    const output = await runAction(DEFAULT_INPUTS, buildSteps());

    expect(output).toContain('No breaking changes found.');
    expect(output).not.toContain('::error::');
  });

  test('fails the step when breakdance finds a breaking change', async () => {
    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        checkBreakingChanges: jest.fn<ActionSteps['checkBreakingChanges']>(
          async () => 1,
        ),
      }),
    );

    expect(output).toContain('::error::Breaking change found.');
  });

  test('fails the step with a clear message when breakdance errors', async () => {
    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        checkBreakingChanges: jest.fn<ActionSteps['checkBreakingChanges']>(
          async () => 2,
        ),
      }),
    );

    expect(output).toContain('::error::The check could not run.');
  });

  test('compares the base and head folders with the path input applied', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, path: 'packages/api' },
      buildSteps({ checkBreakingChanges }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        language: 'typescript',
        binary: '/bin/breakdance',
        base: path.join('/docs/base', 'packages/api'),
        head: path.join('/docs/head', 'packages/api'),
      }),
    );
  });

  test('passes the source-root input to the breakdance check', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, 'source-root': 'packages/testcontainers_core' },
      buildSteps({ checkBreakingChanges }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceRoot: 'packages/testcontainers_core',
      }),
    );
  });

  test('omits the source root from the breakdance check when the input is empty', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, 'source-root': '' },
      buildSteps({ checkBreakingChanges }),
    );

    expect(checkBreakingChanges.mock.calls[0][0]).not.toHaveProperty(
      'sourceRoot',
    );
  });

  test('installs the configured breakdance version', async () => {
    const installBreakdance = jest.fn<ActionSteps['installBreakdance']>(
      async () => '/bin/breakdance',
    );

    await runAction(
      { ...DEFAULT_INPUTS, 'breakdance-version': '1.5.3' },
      buildSteps({ installBreakdance }),
    );

    expect(installBreakdance).toHaveBeenCalledWith('1.5.3', expect.any(String));
  });

  test('installs the shipped breakdance release when no version is set', async () => {
    const installBreakdance = jest.fn<ActionSteps['installBreakdance']>(
      async () => '/bin/breakdance',
    );
    await runAction(
      withoutInput('breakdance-version'),
      buildSteps({ installBreakdance }),
    );

    expect(installBreakdance).toHaveBeenCalledWith(
      PREBUILT_VERSION,
      expect.any(String),
    );
  });

  test('fails when the head commit has no docs', async () => {
    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        downloadDocumentation: async () => {
          throw new Error(
            'No docs artifact named docs-headsha was found in this run.',
          );
        },
      }),
    );

    expect(output).toContain(
      '::error::No docs artifact named docs-headsha was found in this run.',
    );
  });

  test('skips events other than pull_request with a notice', async () => {
    const downloadDocumentation = jest.fn<ActionSteps['downloadDocumentation']>(
      async () => ({ base: '/docs/base', head: '/docs/head' }),
    );

    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({ downloadDocumentation }),
      buildContext('push', {}),
    );

    expect(output).toContain('::notice::');
    expect(output).toContain('not a pull request');
    expect(downloadDocumentation).not.toHaveBeenCalled();
    expect(output).not.toContain('::error::');
  });

  test('fails for a language that breakdance does not support', async () => {
    const downloadDocumentation = jest.fn<ActionSteps['downloadDocumentation']>(
      async () => ({ base: '/docs/base', head: '/docs/head' }),
    );

    const output = await runAction(
      { ...DEFAULT_INPUTS, language: 'cobol' },
      buildSteps({ downloadDocumentation }),
    );

    expect(output).toContain('::error::Unsupported language "cobol".');
    expect(downloadDocumentation).not.toHaveBeenCalled();
  });

  test('fails when the pull request payload has no commits', async () => {
    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps(),
      buildContext('pull_request', { pull_request: { head: {} } }),
    );

    expect(output).toContain(
      '::error::The pull request payload has no head or base commit.',
    );
  });
});

describe('run with a Go finding that has no file', () => {
  test('links a Go finding with no file to its package folder', async () => {
    await runAction(
      { ...DEFAULT_INPUTS, language: 'go' },
      buildSteps({
        checkBreakingChanges: async () => 1,
        listFiles: async () => new Set(['rules/a.go']),
        readFindings: async () => [
          {
            ...summaryFinding('unused'),
            namespace: 'example.com/demo/rules',
            symbol: 'example.com/demo/rules.Off',
            file: null,
            line: null,
          },
        ],
      }),
    );

    expect(readFileSync(summaryFile, 'utf8')).toContain('in folder `rules`');
  });
});

describe('run when the base commit has no docs', () => {
  test('compares the docs of an ancestor and names it when the base commit has none', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        downloadDocumentation: async () => ({
          base: '/docs/base',
          baseDocsSha: 'ancestor-sha',
          head: '/docs/head',
        }),
        checkBreakingChanges,
      }),
    );

    expect(output).toContain('ancestor-sha');
    expect(output).toContain('compared instead');
    expect(checkBreakingChanges).toHaveBeenCalled();
  });

  test('warns and succeeds when the base commit has no docs', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    const output = await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        downloadDocumentation: async () => ({ base: null, head: '/docs/head' }),
        checkBreakingChanges,
      }),
    );

    expect(output).toContain('::warning::');
    expect(output).toContain('nothing was compared');
    expect(output).toContain('this check proves nothing');
    expect(output).not.toContain('::error::');
    expect(checkBreakingChanges).not.toHaveBeenCalled();
  });
});

describe('run with the files at the head commit', () => {
  test('links only the files that exist at the head commit', async () => {
    await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        readFindings: async () => [
          summaryFinding('src/here.ts'),
          summaryFinding('src/generated.ts'),
        ],
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    const summary = readFileSync(summaryFile, 'utf8');
    expect(summary).toContain('/blob/headsha/src/here.ts#L3');
    expect(summary).not.toContain('src/generated.ts');
  });

  test('keeps every link when the files at the head commit cannot be listed', async () => {
    await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        readFindings: async () => [summaryFinding('src/generated.ts')],
        listFiles: async () => undefined,
      }),
    );

    expect(readFileSync(summaryFile, 'utf8')).toContain(
      '/blob/headsha/src/generated.ts#L3',
    );
  });

  test('lists the files at the head commit with the action token', async () => {
    const listFiles = jest.fn<NonNullable<ActionSteps['listFiles']>>(
      async () => undefined,
    );

    await runAction(DEFAULT_INPUTS, buildSteps({ listFiles }));

    expect(listFiles).toHaveBeenCalledWith({
      token: 'token',
      owner: 'octo',
      repo: 'action',
      sha: 'headsha',
    });
  });

  test('lists the files at the base commit with the action token', async () => {
    const listFiles = jest.fn<NonNullable<ActionSteps['listFiles']>>(
      async () => undefined,
    );

    await runAction(DEFAULT_INPUTS, buildSteps({ listFiles }));

    expect(listFiles).toHaveBeenCalledWith({
      token: 'token',
      owner: 'octo',
      repo: 'action',
      sha: 'basesha',
    });
  });

  test('passes the files at the base commit to the check as repoFilesBase', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        checkBreakingChanges,
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({ repoFilesBase: new Set(['src/here.ts']) }),
    );
  });

  test('omits the base files from the check when they cannot be listed', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      DEFAULT_INPUTS,
      buildSteps({ checkBreakingChanges, listFiles: async () => undefined }),
    );

    expect(checkBreakingChanges.mock.calls[0][0]).not.toHaveProperty(
      'repoFilesBase',
    );
  });

  test('omits the base files from the check before breakdance 1.8.1', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, 'breakdance-version': '1.8.0' },
      buildSteps({
        checkBreakingChanges,
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    expect(checkBreakingChanges.mock.calls[0][0]).toHaveProperty('repoFiles');
    expect(checkBreakingChanges.mock.calls[0][0]).not.toHaveProperty(
      'repoFilesBase',
    );
  });

  test('links a removed symbol to the base commit', async () => {
    await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        readFindings: async () => [
          { ...summaryFinding('src/old.ts'), side: 'base' },
        ],
        listFiles: async ({ sha }) =>
          new Set(sha === 'basesha' ? ['src/old.ts'] : []),
      }),
    );

    expect(readFileSync(summaryFile, 'utf8')).toContain(
      '/blob/basesha/src/old.ts#L3',
    );
  });

  test('lists the files once per commit, before the breakdance check runs', async () => {
    const listFiles = jest.fn<NonNullable<ActionSteps['listFiles']>>(
      async () => new Set(['src/here.ts']),
    );
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      DEFAULT_INPUTS,
      buildSteps({ listFiles, checkBreakingChanges }),
    );

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(listFiles.mock.invocationCallOrder[1]).toBeLessThan(
      checkBreakingChanges.mock.invocationCallOrder[0],
    );
  });

  test('passes the files at the head commit to the check as repoFiles', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      DEFAULT_INPUTS,
      buildSteps({
        checkBreakingChanges,
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({ repoFiles: new Set(['src/here.ts']) }),
    );
  });

  test('omits the repository files from the check when they cannot be listed', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      DEFAULT_INPUTS,
      buildSteps({ checkBreakingChanges, listFiles: async () => undefined }),
    );

    expect(checkBreakingChanges.mock.calls[0][0]).not.toHaveProperty(
      'repoFiles',
    );
  });

  test('omits the repository files from the check before breakdance 1.8.0', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, 'breakdance-version': '1.7.1' },
      buildSteps({
        checkBreakingChanges,
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    expect(checkBreakingChanges.mock.calls[0][0]).not.toHaveProperty(
      'repoFiles',
    );
  });

  test('still links only the listed files before breakdance 1.8.0', async () => {
    await runAction(
      { ...DEFAULT_INPUTS, 'breakdance-version': '1.7.1' },
      buildSteps({
        readFindings: async () => [
          summaryFinding('src/here.ts'),
          summaryFinding('src/generated.ts'),
        ],
        listFiles: async () => new Set(['src/here.ts']),
      }),
    );

    const summary = readFileSync(summaryFile, 'utf8');
    expect(summary).toContain('/blob/headsha/src/here.ts#L3');
    expect(summary).not.toContain('src/generated.ts');
  });
});

describe('run without a language input', () => {
  test.each([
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
  ])('detects a %s repository as %s', async (repositoryLanguage, language) => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      withoutInput('language'),
      buildSteps({ checkBreakingChanges }),
      buildContext('pull_request', {
        pull_request: PULL_REQUEST,
        repository: { language: repositoryLanguage },
      }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({ language }),
    );
  });

  test('prefers the language input over the repository language', async () => {
    const checkBreakingChanges = jest.fn<ActionSteps['checkBreakingChanges']>(
      async () => 0,
    );

    await runAction(
      { ...DEFAULT_INPUTS, language: 'go' },
      buildSteps({ checkBreakingChanges }),
      buildContext('pull_request', {
        pull_request: PULL_REQUEST,
        repository: { language: 'TypeScript' },
      }),
    );

    expect(checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'go' }),
    );
  });

  test('names the reported language when it may be unsupported', async () => {
    const output = await runAction(
      withoutInput('language'),
      buildSteps(),
      buildContext('pull_request', {
        pull_request: PULL_REQUEST,
        repository: { language: 'Scala' },
      }),
    );

    expect(output).toContain(
      'GitHub reports this repository as Scala, which may not be supported.',
    );
  });

  test.each([[{ language: null }], [undefined]])(
    'fails when no language is set and the repository is %j',
    async (repository) => {
      const output = await runAction(
        withoutInput('language'),
        buildSteps(),
        buildContext('pull_request', {
          pull_request: PULL_REQUEST,
          repository,
        }),
      );

      expect(output).toContain(
        '::error::Could not detect the language of this repository.',
      );
    },
  );
});

describe('filesFromTree', () => {
  test('lists the blobs of the tree and leaves out its folders', () => {
    expect(
      filesFromTree({
        truncated: false,
        tree: [
          { path: 'src', type: 'tree' },
          { path: 'src/index.ts', type: 'blob' },
        ],
      }),
    ).toEqual(new Set(['src/index.ts']));
  });

  test('gives no list when the tree is truncated', () => {
    expect(
      filesFromTree({
        truncated: true,
        tree: [{ path: 'src/index.ts', type: 'blob' }],
      }),
    ).toBeUndefined();
  });
});
