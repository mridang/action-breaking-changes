/**
 * @file Installs the breakdance binary from its GitHub release and runs its IR
 * import and check commands over two folders of documentation.
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exec, getExecOutput } from '@actions/exec';
import { downloadTool } from '@actions/tool-cache';
import type { Finding } from './formatter/summary-formatter.js';

/** The release asset suffix for each supported Linux CPU architecture. */
const ARCHITECTURES = new Map([
  ['x64', 'amd64'],
  ['arm64', 'arm64'],
]);

/** Matches the snapshot id that `ir import` prints on its own line. */
const SNAPSHOT_PATTERN = /^snapshot (\d+)$/mu;

/** The file mode that makes the downloaded binary executable. */
const EXECUTABLE_MODE = 0o755;

/** The file that `ir check` writes its findings to, inside the work folder. */
const FINDINGS_FILE = 'findings.json';

/** The file that lists the repository's files, inside the work folder. */
const REPO_FILES_FILE = 'repo-files.txt';

/** The file that lists the base commit's files, inside the work folder. */
const REPO_FILES_BASE_FILE = 'repo-files-base.txt';

/** The first breakdance release with the `--repo-files` option, as [major, minor]. */
const REPO_FILES_SINCE = [1, 8] as const;

/** The first breakdance release with the `--repo-files-base` option, as [major, minor, patch]. */
const REPO_FILES_BASE_SINCE = [1, 8, 1] as const;

/** Orders the repository's file paths in the list written for `--repo-files`. */
const collator = new Intl.Collator('en');

/** The inputs that locate the two folders and the database files. */
export interface CheckRequest {
  /** The path of the installed breakdance binary. */
  binary: string;
  /** The language the documentation was generated for. */
  language: string;
  /** The folder with the base commit's documentation. */
  base: string;
  /** The folder with the head commit's documentation. */
  head: string;
  /** The folder that receives the database files. */
  workDir: string;
  /**
   * The repo folder of the documented package, passed as `--source-root`.
   * Omitted when undefined.
   */
  sourceRoot?: string;
  /**
   * The paths of the files in the repository, one per line of the list passed
   * as `--repo-files`. Omitted when undefined.
   */
  repoFiles?: ReadonlySet<string>;
  /**
   * The paths of the files in the repository at the base commit, passed as
   * `--repo-files-base`. Omitted when undefined.
   */
  repoFilesBase?: ReadonlySet<string>;
}

/**
 * Tells whether a breakdance release accepts the `--repo-files` option.
 * @param version - The breakdance release version, without a leading `v`.
 * @returns True when the release is 1.8.0 or later. A version that is not
 * numeric gives false.
 * @example
 * ```ts
 * const ok = supportsRepoFiles('1.8.0'); // true
 * ```
 */
export function supportsRepoFiles(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  const [sinceMajor, sinceMinor] = REPO_FILES_SINCE;
  return major > sinceMajor || (major === sinceMajor && minor >= sinceMinor);
}

/**
 * Tells whether a breakdance release accepts the `--repo-files-base` option.
 * @param version - The breakdance release version, without a leading `v`.
 * @returns True when the release is 1.8.1 or later. A version that is not
 * numeric gives false.
 * @example
 * ```ts
 * const ok = supportsRepoFilesBase('1.8.1'); // true
 * ```
 */
export function supportsRepoFilesBase(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  const [sinceMajor, sinceMinor, sincePatch] = REPO_FILES_BASE_SINCE;
  if (major !== sinceMajor) {
    return major > sinceMajor;
  }
  return minor === sinceMinor ? patch >= sincePatch : minor > sinceMinor;
}

/**
 * Builds the release asset name for the runner's platform.
 * @param platform - The operating system name as Node reports it.
 * @param arch - The CPU architecture as Node reports it.
 * @returns The name of the breakdance release asset.
 * @throws {Error} If breakdance is not published for the platform or the
 * architecture.
 * @example
 * ```ts
 * // Returns 'breakdance-linux-amd64'.
 * const asset = breakdanceAssetName('linux', 'x64');
 * ```
 */
export function breakdanceAssetName(platform: string, arch: string): string {
  if (platform !== 'linux') {
    throw new Error(
      `breakdance is only released for Linux, but this runner is ${platform}.`,
    );
  }
  const suffix = ARCHITECTURES.get(arch);
  if (suffix === undefined) {
    throw new Error(
      `breakdance is not released for the ${arch} architecture on Linux.`,
    );
  }
  return `breakdance-linux-${suffix}`;
}

/**
 * Downloads the breakdance release binary and makes it executable.
 * @param version - The breakdance release version, without a leading `v`.
 * @param workDir - The folder that receives the binary.
 * @returns The path of the executable binary.
 * @throws {Error} If the platform is unsupported or the download fails.
 * @example
 * ```ts
 * const binary = await installBreakdance('1.8.1', '/tmp/work');
 * ```
 */
export async function installBreakdance(
  version: string,
  workDir: string,
): Promise<string> {
  const asset = breakdanceAssetName(process.platform, process.arch);
  const url = `https://github.com/mridang/breakdance/releases/download/v${version}/${asset}`;
  await mkdir(workDir, { recursive: true });
  const binary = await downloadTool(url, path.join(workDir, asset));
  await chmod(binary, EXECUTABLE_MODE);
  return binary;
}

/**
 * Imports a folder of documentation into a database and returns the snapshot
 * id that breakdance assigned to it.
 * @param binary - The path of the breakdance binary.
 * @param language - The language the documentation was generated for.
 * @param input - The folder of documentation to import.
 * @param database - The database file that receives the snapshot.
 * @returns The snapshot id printed by `ir import`.
 * @throws {Error} If the import fails or prints no snapshot id.
 * @example
 * ```ts
 * const id = await importSnapshot('breakdance', 'typescript', './docs', './base.db');
 * ```
 */
export async function importSnapshot(
  binary: string,
  language: string,
  input: string,
  database: string,
): Promise<string> {
  const result = await getExecOutput(
    binary,
    ['ir', 'import', language, input, '--db', database],
    { ignoreReturnCode: true },
  );
  const match = SNAPSHOT_PATTERN.exec(result.stdout);
  if (result.exitCode !== 0 || match === null) {
    throw new Error(
      `Unable to parse the documentation in ${input}, so breaking changes cannot be checked. breakdance said: ${result.stderr.trim() || result.stdout.trim()}. The README lists the documentation tools that are supported.`,
    );
  }
  return match[1];
}

/**
 * Imports the base and head documentation and compares their snapshots.
 * @param request - The binary, the language, the two folders and the work
 * folder.
 * @returns The exit code of `ir check`: 0 when clean, 1 when breaking changes
 * were found, and 2 when the check could not run.
 * @example
 * ```ts
 * const exitCode = await checkBreakingChanges({
 *   binary: '/tmp/breakdance',
 *   language: 'typescript',
 *   base: '/tmp/base',
 *   head: '/tmp/head',
 *   workDir: '/tmp/work',
 * });
 * ```
 */
export async function checkBreakingChanges(
  request: CheckRequest,
): Promise<number> {
  const baseDatabase = path.join(request.workDir, 'base.db');
  const headDatabase = path.join(request.workDir, 'head.db');
  const baseId = await importSnapshot(
    request.binary,
    request.language,
    request.base,
    baseDatabase,
  );
  const headId = await importSnapshot(
    request.binary,
    request.language,
    request.head,
    headDatabase,
  );
  const repoFiles =
    request.repoFiles === undefined
      ? []
      : [
          '--repo-files',
          await writeRepoFiles(request.workDir, request.repoFiles),
        ];
  const repoFilesBase =
    request.repoFilesBase === undefined
      ? []
      : [
          '--repo-files-base',
          await writeRepoFiles(
            request.workDir,
            request.repoFilesBase,
            REPO_FILES_BASE_FILE,
          ),
        ];
  return exec(
    request.binary,
    [
      'ir',
      'check',
      `${baseDatabase}#${baseId}`,
      `${headDatabase}#${headId}`,
      '--language',
      request.language,
      '--reporter',
      `console,github,json:${path.join(request.workDir, FINDINGS_FILE)}`,
      ...(request.sourceRoot === undefined
        ? []
        : ['--source-root', request.sourceRoot]),
      ...repoFiles,
      ...repoFilesBase,
    ],
    { ignoreReturnCode: true },
  );
}

/**
 * Writes the repository's file paths to a list, one per line, for `--repo-files`.
 * @param workDir - The folder that receives the list.
 * @param files - The paths of the files in the repository.
 * @param fileName - The name of the list file inside the work folder.
 * @returns The path of the list file.
 * @example
 * ```ts
 * const listFile = await writeRepoFiles('/tmp/work', new Set(['src/a.ts']));
 * ```
 */
async function writeRepoFiles(
  workDir: string,
  files: ReadonlySet<string>,
  fileName = REPO_FILES_FILE,
): Promise<string> {
  const listFile = path.join(workDir, fileName);
  await writeFile(
    listFile,
    [...files]
      .toSorted(collator.compare)
      .map((file) => `${file}\n`)
      .join(''),
  );
  return listFile;
}

/**
 * Tells whether a value is the list that the `json` reporter writes.
 * @param value - The parsed file.
 * @returns True when the value is a list of findings.
 * @example
 * ```ts
 * const ok = isFindings([]); // true
 * ```
 */
function isFindings(value: unknown): value is Finding[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        'message' in item &&
        'change' in item,
    )
  );
}

/**
 * Reads the findings that `ir check` wrote.
 * @param workDir - The folder the check ran in.
 * @returns The findings, in the order breakdance found them.
 * @throws {Error} If the check wrote no findings file.
 * @example
 * ```ts
 * const findings = await readFindings('/tmp/work');
 * ```
 */
export async function readFindings(workDir: string): Promise<Finding[]> {
  const findings: unknown = JSON.parse(
    await readFile(path.join(workDir, FINDINGS_FILE), 'utf8'),
  );
  if (!isFindings(findings)) {
    throw new TypeError(
      `${FINDINGS_FILE} does not hold a list of findings from breakdance 1.7.0 or later.`,
    );
  }
  return findings;
}
