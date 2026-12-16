/**
 * @file Tests for installing the breakdance binary that ships with the action.
 */
import { constants } from 'node:fs';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { PrebuiltBinaryStrategy } from '../../src/binary/prebuilt-binary-strategy.js';
import { withTemporaryDir } from '../helpers/with-temporary-dir.js';

describe('PrebuiltBinaryStrategy', () => {
  test.each(['breakdance-linux-amd64', 'breakdance-linux-arm64'])(
    'copies %s into the work folder',
    async (asset) =>
      withTemporaryDir(async ({ tmp }) => {
        await writeFile(path.join(tmp, asset), asset);
        const workDir = path.join(tmp, 'work');

        const binary = await new PrebuiltBinaryStrategy(
          asset,
          tmp,
          workDir,
        ).install();

        expect(binary).toBe(path.join(workDir, asset));
        await expect(readFile(binary, 'utf8')).resolves.toBe(asset);
      })(),
  );

  test('makes the copy executable', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await writeFile(path.join(tmp, 'asset'), '', { mode: 0o644 });

      const binary = await new PrebuiltBinaryStrategy(
        'asset',
        tmp,
        path.join(tmp, 'work'),
      ).install();

      await expect(access(binary, constants.X_OK)).resolves.toBeUndefined();
    })());

  test('fails when the action does not contain the binary', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await expect(
        new PrebuiltBinaryStrategy('absent', tmp, tmp).install(),
      ).rejects.toThrow('ENOENT');
    })());
});
