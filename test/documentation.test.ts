/**
 * @file Tests for the docs artifact downloads of a pull request, with the
 * artifact client and the GitHub API replaced by mocks.
 */
/* eslint-disable tslop/no-module-mocking -- the module reads the artifact client and the GitHub API at import time, so both are replaced with jest.unstable_mockModule */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

/** The options that the action passes when it downloads an artifact. */
interface DownloadOptions {
  path: string;
  findBy?: unknown;
}

/** The options that the action passes when it lists artifacts. */
interface ListOptions {
  findBy?: unknown;
}

/** The inputs that locate the docs artifacts of the pull request under test. */
interface DocumentationRequest {
  token: string;
  owner: string;
  repo: string;
  workflow: string;
  headSha: string;
  baseSha: string;
  workDir: string;
}

const artifactClient = {
  listArtifacts:
    jest.fn<
      (
        options?: ListOptions,
      ) => Promise<{ artifacts: { id: number; name: string }[] }>
    >(),
  downloadArtifact:
    jest.fn<(id: number, options: DownloadOptions) => Promise<object>>(),
};

const octokit = {
  rest: {
    actions: {
      listWorkflowRuns:
        jest.fn<() => Promise<{ data: { workflow_runs: { id: number }[] } }>>(),
    },
  },
};

jest.unstable_mockModule('@actions/artifact', () => ({
  default: artifactClient,
}));
jest.unstable_mockModule('@actions/github', () => ({
  getOctokit: () => octokit,
}));

const { downloadDocumentation, documentationArtifactNames } =
  await import('../src/documentation.js');

/* eslint-enable tslop/no-module-mocking -- the module mocks end here */

const HEAD_SHA = 'headsha';
const BASE_SHA = 'basesha';

let workDir: string;

/**
 * Builds the request that the action sends for the pull request under test.
 * @returns The docs request with the shared test commits and folder.
 */
function buildRequest(): DocumentationRequest {
  return {
    token: 'token',
    owner: 'octo',
    repo: 'action',
    workflow: 'docs.yml',
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    workDir,
  };
}

/**
 * Writes a page into the folder that a download was asked to fill.
 * @param destination - The folder the artifact was downloaded into.
 */
async function writeDocumentationPage(destination: string): Promise<void> {
  await writeFile(path.join(destination, 'index.html'), '<h1>docs</h1>');
}

/**
 * Packs a folder holding a page into a raw tar file, as the upload would.
 * @param destination - The folder that receives the tar file.
 * @returns The path of the tar file.
 */
async function writeRawTar(destination: string): Promise<string> {
  const source = path.join(workDir, 'source');
  await mkdir(source, { recursive: true });
  await writeDocumentationPage(source);
  const tarFile = path.join(destination, `docs-${HEAD_SHA}.tar`);
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the fixture packs a raw tar with the system tar, as the artifact upload does
  execFileSync('tar', ['-cf', tarFile, '-C', source, '.']);
  return tarFile;
}

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'documentation-test-'));
  artifactClient.downloadArtifact.mockImplementation(async (_id, options) => {
    await writeDocumentationPage(options.path);
    return {};
  });
  octokit.rest.actions.listWorkflowRuns.mockResolvedValue({
    data: { workflow_runs: [{ id: 9 }] },
  });
  artifactClient.listArtifacts.mockImplementation(async (options) => {
    if (options?.findBy) {
      return { artifacts: [{ id: 5, name: `docs-${BASE_SHA}` }] };
    }
    return { artifacts: [{ id: 2, name: `docs-${HEAD_SHA}` }] };
  });
});

afterEach(async () => {
  jest.clearAllMocks();
  await rm(workDir, { recursive: true, force: true });
});

describe('documentationArtifactNames', () => {
  it('lists the zip name before the raw tar name', () => {
    expect(documentationArtifactNames('abc123')).toEqual([
      'docs-abc123',
      'docs-abc123.tar',
    ]);
  });
});

describe('downloadDocumentation', () => {
  it('downloads the base docs from the base run', async () => {
    const documentation = await downloadDocumentation(buildRequest());

    expect(documentation.base).not.toBeNull();
    await expect(
      readFile(path.join(documentation.base ?? '', 'index.html'), 'utf8'),
    ).resolves.toContain('docs');
    expect(octokit.rest.actions.listWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({
        workflow_id: 'docs.yml',
        head_sha: BASE_SHA,
        event: 'push',
        status: 'success',
      }),
    );
    expect(artifactClient.downloadArtifact).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        findBy: expect.objectContaining({
          workflowRunId: 9,
          repositoryOwner: 'octo',
          repositoryName: 'action',
        }),
      }),
    );
  });

  it('downloads the head docs from the current run', async () => {
    const documentation = await downloadDocumentation(buildRequest());

    await expect(
      readFile(path.join(documentation.head, 'index.html'), 'utf8'),
    ).resolves.toContain('docs');
  });

  it('unpacks a raw tar artifact before returning its folder', async () => {
    artifactClient.listArtifacts.mockImplementation(async (options) => {
      if (options?.findBy) {
        return { artifacts: [] };
      }
      return { artifacts: [{ id: 2, name: `docs-${HEAD_SHA}.tar` }] };
    });
    artifactClient.downloadArtifact.mockImplementation(async (_id, options) => {
      await writeRawTar(options.path);
      return {};
    });

    const documentation = await downloadDocumentation(buildRequest());

    await expect(
      readFile(path.join(documentation.head, 'index.html'), 'utf8'),
    ).resolves.toContain('docs');
  });

  it('returns no base folder when no successful run has the base docs', async () => {
    octokit.rest.actions.listWorkflowRuns.mockResolvedValue({
      data: { workflow_runs: [] },
    });

    const documentation = await downloadDocumentation(buildRequest());

    expect(documentation.base).toBeNull();
    expect(documentation.head).toBeDefined();
  });

  it('returns no base folder when the runs have no docs for the base commit', async () => {
    artifactClient.listArtifacts.mockImplementation(async (options) => {
      if (options?.findBy) {
        return { artifacts: [{ id: 7, name: 'coverage' }] };
      }
      return { artifacts: [{ id: 2, name: `docs-${HEAD_SHA}` }] };
    });

    const documentation = await downloadDocumentation(buildRequest());

    expect(documentation.base).toBeNull();
  });

  it('fails when the current run has no head docs', async () => {
    artifactClient.listArtifacts.mockImplementation(async (options) => {
      if (options?.findBy) {
        return { artifacts: [{ id: 5, name: `docs-${BASE_SHA}` }] };
      }
      return { artifacts: [] };
    });

    await expect(downloadDocumentation(buildRequest())).rejects.toThrow(
      `No docs artifact named docs-${HEAD_SHA} was found in this run.`,
    );
  });
});
