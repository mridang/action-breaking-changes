/**
 * @file Tests for the breakdance installer and runner, with the exec and
 * download helpers replaced by mocks.
 */
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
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

/* eslint-disable tslop/no-module-mocking -- the installer imports the exec and tool-cache helpers at load time, so both are replaced with jest.unstable_mockModule */

/** The options that the runner passes to the exec helpers. */
interface ExecOptions {
  ignoreReturnCode?: boolean;
}

/** The output that the exec helper returns when it captures the output. */
interface CapturedOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const exec =
  jest.fn<
    (command: string, args: string[], options?: ExecOptions) => Promise<number>
  >();
const getExecOutput =
  jest.fn<
    (
      command: string,
      args: string[],
      options?: ExecOptions,
    ) => Promise<CapturedOutput>
  >();
const downloadTool =
  jest.fn<(url: string, destination: string) => Promise<string>>();

jest.unstable_mockModule('@actions/exec', () => ({ exec, getExecOutput }));
jest.unstable_mockModule('@actions/tool-cache', () => ({ downloadTool }));

/* eslint-enable tslop/no-module-mocking -- the module mocks end here */

const {
  breakdanceAssetName,
  checkBreakingChanges,
  importSnapshot,
  installBreakdance,
} = await import('../src/breakdance.js');

let workDir: string;
const originalPlatform = process.platform;
const originalArch = process.arch;

/**
 * Pins the platform and architecture that the installer reads.
 * @param platform - The platform to report.
 * @param arch - The architecture to report.
 */
function pinRunner(platform: string, arch: string): void {
  Object.defineProperty(process, 'platform', { value: platform });
  Object.defineProperty(process, 'arch', { value: arch });
}

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'breakdance-test-'));
});

afterEach(async () => {
  jest.clearAllMocks();
  pinRunner(originalPlatform, originalArch);
  await rm(workDir, { recursive: true, force: true });
});

describe('breakdanceAssetName', () => {
  it('maps linux x64 to the amd64 release asset', () => {
    expect(breakdanceAssetName('linux', 'x64')).toBe('breakdance-linux-amd64');
  });

  it('maps linux arm64 to the arm64 release asset', () => {
    expect(breakdanceAssetName('linux', 'arm64')).toBe(
      'breakdance-linux-arm64',
    );
  });

  it('refuses platforms other than linux', () => {
    expect(() => breakdanceAssetName('darwin', 'arm64')).toThrow(
      'breakdance is only released for Linux, but this runner is darwin.',
    );
  });

  it('refuses architectures that are not released', () => {
    expect(() => breakdanceAssetName('linux', 'ppc64')).toThrow(
      'breakdance is not released for the ppc64 architecture on Linux.',
    );
  });
});

describe('installBreakdance', () => {
  it('downloads the versioned release asset and makes it executable', async () => {
    pinRunner('linux', 'x64');
    const downloaded = path.join(workDir, 'breakdance-linux-amd64');
    await writeFile(downloaded, '#!/bin/sh\n');
    downloadTool.mockResolvedValue(downloaded);

    const binary = await installBreakdance('1.5.3', workDir);

    expect(downloadTool).toHaveBeenCalledWith(
      'https://github.com/mridang/breakdance/releases/download/v1.5.3/breakdance-linux-amd64',
      path.join(workDir, 'breakdance-linux-amd64'),
    );
    expect(binary).toBe(downloaded);
    const { mode } = await stat(binary);
    expect(mode.toString(8).slice(-3)).toBe('755');
  });

  it('fails before downloading on an unsupported platform', async () => {
    pinRunner('win32', 'x64');

    await expect(installBreakdance('1.5.3', workDir)).rejects.toThrow(
      'breakdance is only released for Linux',
    );
    expect(downloadTool).not.toHaveBeenCalled();
  });
});

describe('importSnapshot', () => {
  it('returns the snapshot id that ir import prints', async () => {
    getExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout: 'snapshot 3\n',
      stderr: '',
    });

    await expect(
      importSnapshot('breakdance', 'typescript', './docs', './base.db'),
    ).resolves.toBe('3');
    expect(getExecOutput).toHaveBeenCalledWith(
      'breakdance',
      ['ir', 'import', 'typescript', './docs', '--db', './base.db'],
      expect.objectContaining({ ignoreReturnCode: true }),
    );
  });

  it('throws with the error text when the import exits non-zero', async () => {
    getExecOutput.mockResolvedValue({
      exitCode: 2,
      stdout: '',
      stderr: 'error: no such folder\n',
    });

    await expect(
      importSnapshot('breakdance', 'typescript', './missing', './base.db'),
    ).rejects.toThrow(
      'breakdance could not import ./missing: error: no such folder',
    );
  });

  it('throws when the import prints no snapshot id', async () => {
    getExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout: 'done\n',
      stderr: '',
    });

    await expect(
      importSnapshot('breakdance', 'typescript', './docs', './base.db'),
    ).rejects.toThrow('breakdance could not import ./docs: done');
  });
});

describe('checkBreakingChanges', () => {
  it('imports both folders and returns the exit code of ir check', async () => {
    getExecOutput
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: 'snapshot 1\n',
        stderr: '',
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: 'snapshot 4\n',
        stderr: '',
      });
    exec.mockResolvedValue(1);

    const exitCode = await checkBreakingChanges({
      binary: '/bin/breakdance',
      language: 'typescript',
      base: '/docs/base',
      head: '/docs/head',
      workDir,
    });

    expect(exitCode).toBe(1);
    expect(exec).toHaveBeenCalledWith(
      '/bin/breakdance',
      [
        'ir',
        'check',
        `${path.join(workDir, 'base.db')}#1`,
        `${path.join(workDir, 'head.db')}#4`,
        '--language',
        'typescript',
        '--reporter',
        'console,github',
      ],
      expect.objectContaining({ ignoreReturnCode: true }),
    );
  });
});
