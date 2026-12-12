/**
 * @file Tests for the action's main logic, with the docs and breakdance modules
 * replaced by mocks.
 */
/* eslint-disable tslop/no-module-mocking -- the entrypoint imports the GitHub and core helpers at load time, so each module is replaced with jest.unstable_mockModule */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';

/** The inputs that locate the docs artifacts, as the documentation module reads them. */
interface DocumentationRequest {
  token: string;
  owner: string;
  repo: string;
  workflow: string;
  headSha: string;
  baseSha: string;
  workDir: string;
}

/** The inputs that the entrypoint passes to the breakdance check. */
interface BreakingCheckRequest {
  binary: string;
  language: string;
  base: string;
  head: string;
  workDir: string;
}

/** The pull request object carried by the event payload. */
interface EventPayload {
  pull_request?: unknown;
}

const inputs: Record<string, string> = {};

const core = {
  getInput: jest.fn((name: string) => inputs[name] ?? ''),
  info: jest.fn(),
  notice: jest.fn(),
  setFailed: jest.fn(),
  warning: jest.fn(),
};

const github = {
  context: {
    eventName: 'pull_request',
    payload: {} as EventPayload,
    repo: { owner: 'octo', repo: 'action' },
  },
};

const documentation = {
  downloadDocumentation: jest.fn<
    (request: DocumentationRequest) => Promise<{
      base: string | null;
      head: string;
    }>
  >(),
};

const breakdance = {
  installBreakdance:
    jest.fn<(version: string, workDir: string) => Promise<string>>(),
  checkBreakingChanges:
    jest.fn<(request: BreakingCheckRequest) => Promise<number>>(),
};

jest.unstable_mockModule('@actions/core', () => core);
jest.unstable_mockModule('@actions/github', () => github);
jest.unstable_mockModule('../src/documentation.js', () => documentation);
jest.unstable_mockModule('../src/breakdance.js', () => breakdance);

const { run } = await import('../src/index.js');

/* eslint-enable tslop/no-module-mocking -- the module mocks end here */

/** The head and base commits of the pull request in every test. */
const PULL_REQUEST = {
  head: { sha: 'headsha' },
  base: { sha: 'basesha' },
};

let runnerTemporary: string;

beforeEach(async () => {
  runnerTemporary = await mkdtemp(path.join(tmpdir(), 'index-test-'));
  process.env.RUNNER_TEMP = runnerTemporary;
  Object.assign(inputs, {
    language: 'typescript',
    'github-token': 'token',
    workflow: 'docs.yml',
    path: '.',
    'breakdance-version': '1.5.3',
  });
  github.context.eventName = 'pull_request';
  github.context.payload = { pull_request: PULL_REQUEST };
  documentation.downloadDocumentation.mockResolvedValue({
    base: '/docs/base',
    head: '/docs/head',
  });
  breakdance.installBreakdance.mockResolvedValue('/bin/breakdance');
  breakdance.checkBreakingChanges.mockResolvedValue(0);
});

afterEach(async () => {
  jest.clearAllMocks();
  delete process.env.RUNNER_TEMP;
  await rm(runnerTemporary, { recursive: true, force: true });
});

describe('run', () => {
  it('reports no breaking changes when breakdance exits 0', async () => {
    await run();

    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.info).toHaveBeenCalledWith('No breaking changes found.');
  });

  it('fails the step when breakdance finds a breaking change', async () => {
    breakdance.checkBreakingChanges.mockResolvedValue(1);

    await run();

    expect(core.setFailed).toHaveBeenCalledWith('Breaking change found.');
  });

  it('fails the step with a clear message when breakdance errors', async () => {
    breakdance.checkBreakingChanges.mockResolvedValue(2);

    await run();

    expect(core.setFailed).toHaveBeenCalledWith('The check could not run.');
  });

  it('compares the base and head folders with the path input applied', async () => {
    inputs.path = 'packages/api';

    await run();

    expect(breakdance.checkBreakingChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        language: 'typescript',
        binary: '/bin/breakdance',
        base: path.join('/docs/base', 'packages/api'),
        head: path.join('/docs/head', 'packages/api'),
      }),
    );
  });

  it('installs the configured breakdance version', async () => {
    inputs['breakdance-version'] = '1.6.0';

    await run();

    expect(breakdance.installBreakdance).toHaveBeenCalledWith(
      '1.6.0',
      expect.any(String),
    );
  });

  it('warns and succeeds when the base commit has no docs', async () => {
    documentation.downloadDocumentation.mockResolvedValue({
      base: null,
      head: '/docs/head',
    });

    await run();

    expect(core.warning).toHaveBeenCalledWith(
      expect.stringContaining('nothing was compared'),
    );
    expect(breakdance.checkBreakingChanges).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('fails when the head commit has no docs', async () => {
    documentation.downloadDocumentation.mockRejectedValue(
      new Error('No docs artifact named docs-headsha was found in this run.'),
    );

    await run();

    expect(core.setFailed).toHaveBeenCalledWith(
      'No docs artifact named docs-headsha was found in this run.',
    );
  });

  it('skips events other than pull_request with a notice', async () => {
    github.context.eventName = 'push';

    await run();

    expect(core.notice).toHaveBeenCalledWith(
      expect.stringContaining('not a pull request'),
    );
    expect(documentation.downloadDocumentation).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('fails for a language that breakdance does not support', async () => {
    inputs.language = 'cobol';

    await run();

    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining('Unsupported language "cobol"'),
    );
    expect(documentation.downloadDocumentation).not.toHaveBeenCalled();
  });

  it('fails when the pull request payload has no commits', async () => {
    github.context.payload = { pull_request: { head: {} } };

    await run();

    expect(core.setFailed).toHaveBeenCalledWith(
      'The pull request payload has no head or base commit.',
    );
  });
});
