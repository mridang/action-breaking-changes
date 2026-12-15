/**
 * @file Tests for the docs artifact downloads of a pull request. The GitHub
 * calls are replaced by a fake client passed to the download, and the tar
 * files are real archives packed with the system tar.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, jest, test } from '@jest/globals';
import {
  documentationArtifactNames,
  successfulPushRunIds,
  downloadDocumentation,
  firstNamedArtifact,
  isTarFile,
  unpackArtifact,
} from '../src/documentation.js';
import { withTemporaryDir } from './helpers/with-temporary-dir.js';
import type {
  DocumentationClient,
  DocumentationRequest,
  NamedArtifact,
  RunLocation,
} from '../src/documentation.js';

const HEAD_SHA = 'headsha';
const BASE_SHA = 'basesha';

/**
 * Writes a page into a folder, as a downloaded docs artifact contains it.
 * @param destination - The folder that receives the page.
 * @example
 * ```ts
 * await writeDocumentationPage('/tmp/raw');
 * ```
 */
async function writeDocumentationPage(destination: string): Promise<void> {
  await writeFile(path.join(destination, 'index.html'), '<h1>docs</h1>');
}

/**
 * Packs a folder that holds a page into a raw tar file, as the upload does.
 * @param folder - The folder that receives the tar file.
 * @returns The path of the tar file.
 * @example
 * ```ts
 * const tarFile = await writeRawTar('/tmp/work');
 * ```
 */
async function writeRawTar(folder: string): Promise<string> {
  const source = path.join(folder, 'source');
  await mkdir(source, { recursive: true });
  await writeDocumentationPage(source);
  const tarFile = path.join(folder, `docs-${HEAD_SHA}.tar`);
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the fixture packs a raw tar with the system tar, as the artifact upload does
  execFileSync('tar', ['-cf', tarFile, '-C', source, '.']);
  return tarFile;
}

/**
 * Builds the request that the action sends for the pull request under test.
 * @param workDir - The folder that receives every download.
 * @returns The docs request with the shared test commits.
 * @example
 * ```ts
 * const request = buildRequest('/tmp/work');
 * ```
 */
function buildRequest(workDir: string): DocumentationRequest {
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
 * Builds a fake GitHub client. By default the base run is 9 and holds the base
 * docs, and the current run holds the head docs.
 * @param overrides - The calls to replace.
 * @returns The fake client.
 * @example
 * ```ts
 * const client = fakeClient({ listRunIds: async () => [] });
 * ```
 */
function fakeClient(
  overrides: Partial<DocumentationClient> = {},
): DocumentationClient {
  return {
    listRunIds: jest.fn<DocumentationClient['listRunIds']>(async () => [9]),
    listAncestorShas: jest.fn<DocumentationClient['listAncestorShas']>(
      async () => [],
    ),
    listArtifacts: jest.fn<DocumentationClient['listArtifacts']>(
      async (location?: RunLocation): Promise<NamedArtifact[]> =>
        location === undefined
          ? [{ id: 2, name: `docs-${HEAD_SHA}` }]
          : [{ id: 5, name: `docs-${BASE_SHA}` }],
    ),
    downloadArtifact: jest.fn<DocumentationClient['downloadArtifact']>(
      async (_id, destination) => writeDocumentationPage(destination),
    ),
    ...overrides,
  };
}

describe('documentationArtifactNames', () => {
  test('lists the zip name before the raw tar name', () => {
    expect(documentationArtifactNames('abc123')).toEqual([
      'docs-abc123',
      'docs-abc123.tar',
    ]);
  });
});

describe('firstNamedArtifact', () => {
  test('returns the artifact of the first name that is present', () => {
    const artifacts = [
      { id: 1, name: 'docs-abc.tar' },
      { id: 2, name: 'docs-abc' },
    ];

    expect(firstNamedArtifact(artifacts, ['docs-abc', 'docs-abc.tar'])).toBe(
      artifacts[1],
    );
  });

  test('returns undefined when no name matches', () => {
    expect(
      firstNamedArtifact([{ id: 1, name: 'coverage' }], ['docs-abc']),
    ).toBeUndefined();
  });
});

describe('isTarFile', () => {
  test('recognises a raw tar archive', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const tarFile = await writeRawTar(tmp);

      await expect(isTarFile(tarFile)).resolves.toBe(true);
    })());

  test('rejects a file that is not a tar archive', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const plain = path.join(tmp, 'plain.txt');
      await writeFile(plain, 'not a tar archive');

      await expect(isTarFile(plain)).resolves.toBe(false);
    })());
});

describe('unpackArtifact', () => {
  test('returns a downloaded folder unchanged when it holds no tar file', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const downloaded = path.join(tmp, 'raw');
      await mkdir(downloaded);
      await writeDocumentationPage(downloaded);

      await expect(
        unpackArtifact(downloaded, path.join(tmp, 'docs')),
      ).resolves.toBe(downloaded);
    })());

  test('extracts a raw tar file into the docs folder', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const downloaded = path.join(tmp, 'raw');
      await mkdir(downloaded);
      await writeRawTar(downloaded);
      const unpackInto = path.join(tmp, 'docs');

      const unpacked = await unpackArtifact(downloaded, unpackInto);

      expect(unpacked).toBe(unpackInto);
      await expect(
        readFile(path.join(unpacked, 'index.html'), 'utf8'),
      ).resolves.toContain('docs');
    })());
});

describe('downloadDocumentation', () => {
  test('downloads the base docs from the base run', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const listRunIds = jest.fn<DocumentationClient['listRunIds']>(
        async () => [9],
      );
      const downloadArtifact = jest.fn<DocumentationClient['downloadArtifact']>(
        async (_id, destination) => writeDocumentationPage(destination),
      );

      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        fakeClient({ listRunIds, downloadArtifact }),
      );

      await expect(
        readFile(path.join(documentation.base ?? '', 'index.html'), 'utf8'),
      ).resolves.toContain('docs');
      expect(listRunIds).toHaveBeenCalledWith(
        expect.objectContaining({ workflow: 'docs.yml' }),
        BASE_SHA,
      );
      expect(downloadArtifact).toHaveBeenCalledWith(5, expect.any(String), {
        token: 'token',
        workflowRunId: 9,
        repositoryOwner: 'octo',
        repositoryName: 'action',
      });
    })());

  test('downloads the head docs from the current run', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        fakeClient(),
      );

      await expect(
        readFile(path.join(documentation.head, 'index.html'), 'utf8'),
      ).resolves.toContain('docs');
    })());

  test('unpacks a raw tar head artifact before returning its folder', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = fakeClient({
        listArtifacts: async (location?: RunLocation) =>
          location === undefined
            ? [{ id: 2, name: `docs-${HEAD_SHA}.tar` }]
            : [],
        downloadArtifact: async (_id, destination) => {
          await writeRawTar(destination);
        },
      });

      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        client,
      );

      await expect(
        readFile(path.join(documentation.head, 'index.html'), 'utf8'),
      ).resolves.toContain('docs');
    })());

  test('returns no base folder when no successful run exists for the base commit', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        fakeClient({ listRunIds: async () => [] }),
      );

      expect(documentation.base).toBeNull();
      expect(documentation.head).toBeDefined();
    })());

  test('returns no base folder when the runs have no docs for the base commit', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = fakeClient({
        listArtifacts: async (location?: RunLocation) =>
          location === undefined
            ? [{ id: 2, name: `docs-${HEAD_SHA}` }]
            : [{ id: 7, name: 'coverage' }],
      });

      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        client,
      );

      expect(documentation.base).toBeNull();
    })());

  test('falls back to the nearest ancestor of the base commit that has docs', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const listRunIds = jest.fn<DocumentationClient['listRunIds']>(
        async (_request, sha) => (sha === 'ancestor2' ? [9] : []),
      );
      const client = fakeClient({
        listRunIds,
        listAncestorShas: async () => ['ancestor1', 'ancestor2', 'ancestor3'],
        listArtifacts: async (location?: RunLocation) =>
          location === undefined
            ? [{ id: 2, name: `docs-${HEAD_SHA}` }]
            : [{ id: 5, name: 'docs-ancestor2' }],
      });

      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        client,
      );

      expect(documentation.base).not.toBeNull();
      expect(documentation.baseDocsSha).toBe('ancestor2');
      expect(listRunIds).not.toHaveBeenCalledWith(
        expect.anything(),
        'ancestor3',
      );
    })());

  test('uses the base commit itself when it has docs', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const listAncestorShas = jest.fn<DocumentationClient['listAncestorShas']>(
        async () => ['ancestor1'],
      );

      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        fakeClient({ listAncestorShas }),
      );

      expect(documentation.baseDocsSha).toBe(BASE_SHA);
      expect(listAncestorShas).not.toHaveBeenCalled();
    })());

  test('returns no base folder when neither the base commit nor an ancestor has docs', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const documentation = await downloadDocumentation(
        buildRequest(tmp),
        fakeClient({
          listRunIds: async () => [],
          listAncestorShas: async () => ['ancestor1'],
        }),
      );

      expect(documentation.base).toBeNull();
      expect(documentation.baseDocsSha).toBeUndefined();
    })());

  test('fails when the current run has no head docs', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = fakeClient({
        listArtifacts: async (location?: RunLocation) =>
          location === undefined ? [] : [{ id: 5, name: `docs-${BASE_SHA}` }],
      });

      await expect(
        downloadDocumentation(buildRequest(tmp), client),
      ).rejects.toThrow(
        `No docs artifact named docs-${HEAD_SHA} was found in this run.`,
      );
    })());
});

describe('successfulPushRunIds', () => {
  test('keeps only the successful runs that a push started', () => {
    expect(
      successfulPushRunIds([
        { id: 1, event: 'push', conclusion: 'success' },
        { id: 2, event: 'pull_request', conclusion: 'success' },
        { id: 3, event: 'push', conclusion: 'failure' },
        { id: 4, event: 'push', conclusion: null },
      ]),
    ).toEqual([1]);
  });
});
