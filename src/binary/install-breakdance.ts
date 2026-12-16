/**
 * @file Selects how the breakdance binary is obtained for a requested version.
 */
import os from 'node:os';
import path from 'node:path';
import { isFeatureAvailable, restoreCache, saveCache } from '@actions/cache';
import { downloadTool } from '@actions/tool-cache';
import release from '../breakdance-release.json' with { type: 'json' };
import { breakdanceAssetName } from './asset.js';
import { PrebuiltBinaryStrategy } from './prebuilt-binary-strategy.js';
import { VersionBinaryStrategy } from './version-binary-strategy.js';
import type { BinaryStrategy } from './binary-strategy.js';

/** The breakdance release that is shipped inside the action. */
export const PREBUILT_VERSION: string = release.version;

/**
 * Picks the strategy for a breakdance release.
 * @param version - The breakdance release version, without a leading `v`.
 * @param asset - The name of the release asset for the runner.
 * @param workDir - The folder that receives a copy of the shipped binary.
 * @param bundleDir - The folder of the running bundle, which holds the shipped
 * binaries. Defaults to the folder of the script that Node is running.
 * @returns The prebuilt strategy for the shipped release, and the version
 * strategy for any other.
 * @example
 * ```ts
 * const strategy = binaryStrategyFor('1.8.1', 'breakdance-linux-amd64', '/tmp/work');
 * ```
 */
export function binaryStrategyFor(
  version: string,
  asset: string,
  workDir: string,
  bundleDir: string = path.dirname(process.argv[1]),
): BinaryStrategy {
  return version === PREBUILT_VERSION
    ? new PrebuiltBinaryStrategy(asset, path.join(bundleDir, 'bin'), workDir)
    : new VersionBinaryStrategy(
        version,
        asset,
        process.env.RUNNER_TEMP ?? os.tmpdir(),
        { isFeatureAvailable, restoreCache, saveCache, downloadTool },
      );
}

/**
 * Installs a breakdance release on the runner.
 * @param version - The breakdance release version, without a leading `v`.
 * @param workDir - The folder that receives a copy of the shipped binary.
 * @returns The path of the executable binary.
 * @throws {Error} If the platform is unsupported or the binary cannot be obtained.
 * @example
 * ```ts
 * const binary = await installBreakdance(PREBUILT_VERSION, '/tmp/work');
 * ```
 */
export async function installBreakdance(
  version: string,
  workDir: string,
): Promise<string> {
  return binaryStrategyFor(
    version,
    breakdanceAssetName(process.platform, process.arch),
    workDir,
  ).install();
}
