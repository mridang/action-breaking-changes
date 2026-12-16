/**
 * @file Tests for installing a chosen breakdance release through the Actions
 * cache. The cache and the download are replaced with fakes.
 */
import { constants } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, jest, test } from '@jest/globals';
import { VersionBinaryStrategy } from '../../src/binary/version-binary-strategy.js';
import { withTemporaryDir } from '../helpers/with-temporary-dir.js';
import type { VersionBinaryClient } from '../../src/binary/version-binary-strategy.js';

const ASSET = 'breakdance-linux-amd64';
const KEY = `breakdance-1.5.3-${ASSET}`;

/**
 * Builds a fake client that misses the cache and downloads a marker file.
 * @param overrides - The calls to replace.
 * @returns The fake client.
 * @example
 * ```ts
 * const client = buildClient();
 * ```
 */
function buildClient(overrides: Partial<VersionBinaryClient> = {}) {
  return {
    isFeatureAvailable: jest.fn<VersionBinaryClient['isFeatureAvailable']>(
      () => true,
    ),
    restoreCache: jest.fn<VersionBinaryClient['restoreCache']>(
      async () => undefined,
    ),
    saveCache: jest.fn<VersionBinaryClient['saveCache']>(async () => 1),
    downloadTool: jest.fn<VersionBinaryClient['downloadTool']>(
      async (_url, destination = '') => {
        await writeFile(destination, 'downloaded');
        return destination;
      },
    ),
    ...overrides,
  };
}

describe('VersionBinaryStrategy', () => {
  test('downloads the release on a cache miss', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient();

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('downloaded');
      expect(client.downloadTool).toHaveBeenCalledWith(
        `https://github.com/mridang/breakdance/releases/download/v1.5.3/${ASSET}`,
        binary,
      );
    })());

  test('saves the download under a key of the version and asset', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient();

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      expect(client.saveCache).toHaveBeenCalledWith(
        [path.dirname(binary)],
        KEY,
      );
    })());

  test('does not download on a cache hit', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        restoreCache: jest.fn<VersionBinaryClient['restoreCache']>(
          async ([folder], key) => {
            await mkdir(folder, { recursive: true });
            await writeFile(path.join(folder, ASSET), 'cached');
            return key;
          },
        ),
      });

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('cached');
      expect(client.downloadTool).not.toHaveBeenCalled();
      expect(client.saveCache).not.toHaveBeenCalled();
    })());

  test('makes the binary executable', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        buildClient(),
      ).install();

      await expect(access(binary, constants.X_OK)).resolves.toBeUndefined();
    })());

  test('downloads when the restore fails', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        restoreCache: jest.fn<VersionBinaryClient['restoreCache']>(async () => {
          throw new Error('unreachable');
        }),
      });

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('downloaded');
    })());

  test('replaces a partial file left behind by a failed restore', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        restoreCache: jest.fn<VersionBinaryClient['restoreCache']>(
          async ([folder]) => {
            await writeFile(path.join(folder, ASSET), 'partial');
            throw new Error('interrupted');
          },
        ),
        downloadTool: jest.fn<VersionBinaryClient['downloadTool']>(
          async (_url, destination = '') => {
            await writeFile(destination, 'downloaded', { flag: 'wx' });
            return destination;
          },
        ),
      });

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('downloaded');
    })());

  test('still installs when the save fails', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        saveCache: jest.fn<VersionBinaryClient['saveCache']>(async () => {
          throw new Error('read only');
        }),
      });

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('downloaded');
    })());

  test('leaves the cache alone when the runner has none', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        isFeatureAvailable: jest.fn<VersionBinaryClient['isFeatureAvailable']>(
          () => false,
        ),
      });

      const binary = await new VersionBinaryStrategy(
        '1.5.3',
        ASSET,
        tmp,
        client,
      ).install();

      await expect(readFile(binary, 'utf8')).resolves.toBe('downloaded');
      expect(client.restoreCache).not.toHaveBeenCalled();
      expect(client.saveCache).not.toHaveBeenCalled();
    })());

  test('fails when the release cannot be downloaded', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const client = buildClient({
        downloadTool: jest.fn<VersionBinaryClient['downloadTool']>(async () => {
          throw new Error('Unexpected HTTP response: 404');
        }),
      });

      await expect(
        new VersionBinaryStrategy('1.5.3', ASSET, tmp, client).install(),
      ).rejects.toThrow('404');
    })());
});
