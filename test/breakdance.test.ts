/**
 * @file Tests for the breakdance runner and asset naming. The runner tests
 * call a stand-in binary written to a temporary folder, so no breakdance
 * release is downloaded.
 */
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import {
  breakdanceAssetName,
  checkBreakingChanges,
  importSnapshot,
  readFindings,
  supportsRepoFiles,
  supportsRepoFilesBase,
} from '../src/breakdance.js';
import { withTemporaryDir } from './helpers/with-temporary-dir.js';

/**
 * The stand-in breakdance binary. `ir import` prints a snapshot id, or fails
 * when the folder name ends in `missing`. `ir check` appends its arguments to
 * the log file named in `fake-config.json`, next to the binary, and exits with
 * the code given there. The config file is read instead of the environment,
 * because Jest does not pass environment changes on to child processes.
 */
const FAKE_BINARY = String.raw`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const config = JSON.parse(
  readFileSync(path.join(__dirname, 'fake-config.json'), 'utf8'),
);
const [command, subcommand, language, input] = process.argv.slice(2);
if (command !== 'ir') {
  process.exit(64);
}
if (subcommand === 'import') {
  if (input.endsWith('missing')) {
    process.stderr.write('error: no such folder\n');
    process.exit(2);
  }
  if (input.endsWith('nosnap')) {
    process.stdout.write('done\n');
    process.exit(0);
  }
  process.stdout.write(input.endsWith('base') ? 'snapshot 1\n' : 'snapshot 4\n');
  process.exit(0);
}
appendFileSync(config.logFile, JSON.stringify(process.argv.slice(2)) + '\n');
process.exit(config.checkExit);
`;

/**
 * Writes the stand-in breakdance binary, and its config, into a folder.
 * @param folder - The folder that receives the binary.
 * @param checkExit - The exit code that `ir check` returns.
 * @returns The path of the binary and the path of the check log.
 * @example
 * ```ts
 * const { binary, logFile } = await writeFakeBinary('/tmp/work', 1);
 * ```
 */
async function writeFakeBinary(
  folder: string,
  checkExit = 0,
): Promise<{ binary: string; logFile: string }> {
  const binary = path.join(folder, 'breakdance');
  const logFile = path.join(folder, 'check.log');
  await writeFile(binary, FAKE_BINARY);
  await chmod(binary, 0o755);
  await writeFile(
    path.join(folder, 'fake-config.json'),
    JSON.stringify({ checkExit, logFile }),
  );
  return { binary, logFile };
}

describe('breakdanceAssetName', () => {
  test('maps linux x64 to the amd64 release asset', () => {
    expect(breakdanceAssetName('linux', 'x64')).toBe('breakdance-linux-amd64');
  });

  test('maps linux arm64 to the arm64 release asset', () => {
    expect(breakdanceAssetName('linux', 'arm64')).toBe(
      'breakdance-linux-arm64',
    );
  });

  test('refuses platforms other than linux', () => {
    expect(() => breakdanceAssetName('darwin', 'arm64')).toThrow(
      'breakdance is only released for Linux, but this runner is darwin.',
    );
  });

  test('refuses architectures that are not released', () => {
    expect(() => breakdanceAssetName('linux', 'ppc64')).toThrow(
      'breakdance is not released for the ppc64 architecture on Linux.',
    );
  });
});

describe('importSnapshot', () => {
  test('returns the snapshot id that ir import prints', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary } = await writeFakeBinary(tmp);

      await expect(
        importSnapshot(binary, 'typescript', './base', path.join(tmp, 'a.db')),
      ).resolves.toBe('1');
    })());

  test('throws with the error text when the import exits non-zero', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary } = await writeFakeBinary(tmp);

      await expect(
        importSnapshot(
          binary,
          'typescript',
          './missing',
          path.join(tmp, 'a.db'),
        ),
      ).rejects.toThrow(
        'Unable to parse the documentation in ./missing, so breaking changes cannot be checked. breakdance said: error: no such folder.',
      );
    })());

  test('throws when the import prints no snapshot id', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary } = await writeFakeBinary(tmp);

      await expect(
        importSnapshot(
          binary,
          'typescript',
          './nosnap',
          path.join(tmp, 'a.db'),
        ),
      ).rejects.toThrow(
        'Unable to parse the documentation in ./nosnap, so breaking changes cannot be checked. breakdance said: done.',
      );
    })());
});

describe('checkBreakingChanges', () => {
  test('imports both folders and returns the exit code of ir check', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 1);

      const exitCode = await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
      });

      expect(exitCode).toBe(1);
      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      expect(logged).toEqual([
        'ir',
        'check',
        `${path.join(tmp, 'base.db')}#1`,
        `${path.join(tmp, 'head.db')}#4`,
        '--language',
        'typescript',
        '--reporter',
        `console,github,json:${path.join(tmp, 'findings.json')}`,
      ]);
    })());

  test('appends --source-root when a source root is given', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
        sourceRoot: 'packages/testcontainers_core',
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      expect(logged).toEqual([
        'ir',
        'check',
        `${path.join(tmp, 'base.db')}#1`,
        `${path.join(tmp, 'head.db')}#4`,
        '--language',
        'typescript',
        '--reporter',
        `console,github,json:${path.join(tmp, 'findings.json')}`,
        '--source-root',
        'packages/testcontainers_core',
      ]);
    })());

  test('omits --source-root when no source root is given', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      expect(logged).not.toContain('--source-root');
    })());

  test('writes the repository files to a list and passes it as --repo-files', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
        repoFiles: new Set(['src/b.ts', 'src/a.ts']),
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      const listFile = path.join(tmp, 'repo-files.txt');
      expect(logged).toEqual(
        expect.arrayContaining(['--repo-files', listFile]),
      );
      await expect(readFile(listFile, 'utf8')).resolves.toBe(
        'src/a.ts\nsrc/b.ts\n',
      );
    })());

  test('writes the base files to a list and passes it as --repo-files-base', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
        repoFiles: new Set(['src/new.ts']),
        repoFilesBase: new Set(['src/old.ts', 'src/new.ts']),
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      const listFile = path.join(tmp, 'repo-files-base.txt');
      expect(logged).toEqual(
        expect.arrayContaining(['--repo-files-base', listFile]),
      );
      await expect(readFile(listFile, 'utf8')).resolves.toBe(
        'src/new.ts\nsrc/old.ts\n',
      );
    })());

  test('omits --repo-files-base when no list of base files is given', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
        repoFiles: new Set(['src/new.ts']),
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      expect(logged).not.toContain('--repo-files-base');
    })());

  test('omits --repo-files when no list of repository files is given', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp, 0);

      await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
      });

      const logged: unknown = JSON.parse(await readFile(logFile, 'utf8'));
      expect(logged).not.toContain('--repo-files');
    })());

  test('returns exit code 2 when ir check cannot run', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary } = await writeFakeBinary(tmp, 2);

      const exitCode = await checkBreakingChanges({
        binary,
        language: 'typescript',
        base: path.join(tmp, 'base'),
        head: path.join(tmp, 'head'),
        workDir: tmp,
      });

      expect(exitCode).toBe(2);
    })());

  test('throws without checking when the base import fails', async () =>
    withTemporaryDir(async ({ tmp }) => {
      const { binary, logFile } = await writeFakeBinary(tmp);

      await expect(
        checkBreakingChanges({
          binary,
          language: 'typescript',
          base: path.join(tmp, 'missing'),
          head: path.join(tmp, 'head'),
          workDir: tmp,
        }),
      ).rejects.toThrow('Unable to parse the documentation');
      await expect(readFile(logFile, 'utf8')).rejects.toThrow();
    })());
});

describe('supportsRepoFiles', () => {
  test.each([
    ['1.8.0', true],
    ['1.8.1', true],
    ['1.9.0', true],
    ['2.0.0', true],
    ['1.7.1', false],
    ['1.7.9', false],
    ['1.0.0', false],
    ['latest', false],
  ])('gives %s as %s', (version, expected) => {
    expect(supportsRepoFiles(version)).toBe(expected);
  });
});

describe('supportsRepoFilesBase', () => {
  test.each([
    ['1.8.1', true],
    ['1.8.2', true],
    ['1.9.0', true],
    ['2.0.0', true],
    ['1.8.0', false],
    ['1.7.9', false],
    ['1.0.0', false],
    ['latest', false],
  ])('gives %s as %s', (version, expected) => {
    expect(supportsRepoFilesBase(version)).toBe(expected);
  });
});

describe('readFindings', () => {
  test('reads the findings that ir check wrote', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await writeFile(
        path.join(tmp, 'findings.json'),
        '[{"message":"m","change":"c"}]',
      );

      await expect(readFindings(tmp)).resolves.toEqual([
        { message: 'm', change: 'c' },
      ]);
    })());

  test('refuses a file that is not a list of findings', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await writeFile(path.join(tmp, 'findings.json'), '{}');

      await expect(readFindings(tmp)).rejects.toThrow('does not hold');
    })());

  test('refuses findings from a breakdance older than 1.7.0', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await writeFile(path.join(tmp, 'findings.json'), '[{"message":"m"}]');

      await expect(readFindings(tmp)).rejects.toThrow('1.7.0');
    })());

  test('throws when the check wrote no findings', async () =>
    withTemporaryDir(async ({ tmp }) => {
      await expect(readFindings(tmp)).rejects.toThrow('findings.json');
    })());
});
