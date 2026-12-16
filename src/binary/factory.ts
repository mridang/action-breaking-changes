/**
 * @file Selects how the breakdance binary is obtained for a requested release.
 */
import os from 'node:os';
import path from 'node:path';
import { isFeatureAvailable, restoreCache, saveCache } from '@actions/cache';
import { downloadTool } from '@actions/tool-cache';
import { breakdanceAssetName } from './asset.js';
import release from './release.json' with { type: 'json' };
import { Prebuilt, Versioned } from './strategies/index.js';
import type { Strategy } from './strategies/index.js';

/** Creates the {@link Strategy} that provides a given breakdance release. */
export class Factory {
  /** The breakdance release that is shipped inside the action. */
  public static readonly prebuiltVersion: string = release.version;

  /**
   * Creates the factory.
   * @param workDir - The folder that receives a copy of the shipped binary.
   * @param bundleDir - The folder of the running bundle, which holds the
   * shipped binaries in `bin`. Defaults to the folder of the script that Node
   * is running.
   * @example
   * ```ts
   * const factory = new Factory('/tmp/work');
   * ```
   */
  constructor(
    private readonly workDir: string,
    private readonly bundleDir: string = path.dirname(process.argv[1]),
  ) {}

  /**
   * Creates the strategy for a breakdance release on this runner.
   * @param version - The breakdance release version, without a leading `v`.
   * @param platform - The operating system name as Node reports it. Defaults
   * to the runner's.
   * @param arch - The CPU architecture as Node reports it. Defaults to the
   * runner's.
   * @returns A {@link Prebuilt} strategy for the shipped release, and a
   * {@link Versioned} strategy for any other.
   * @throws {Error} If breakdance is not released for the runner's platform or
   * architecture.
   * @example
   * ```ts
   * const binary = await factory.create('1.5.3').install();
   * ```
   */
  public create(
    version: string,
    platform: string = process.platform,
    arch: string = process.arch,
  ): Strategy {
    const asset = breakdanceAssetName(platform, arch);
    return version === Factory.prebuiltVersion
      ? new Prebuilt(asset, path.join(this.bundleDir, 'bin'), this.workDir)
      : new Versioned(version, asset, process.env.RUNNER_TEMP ?? os.tmpdir(), {
          isFeatureAvailable,
          restoreCache,
          saveCache,
          downloadTool,
        });
  }
}
