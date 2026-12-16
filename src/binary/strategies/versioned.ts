/**
 * @file Provides a chosen breakdance release, from the GitHub Actions cache
 * when it is there and from GitHub Releases otherwise.
 */
import { chmod, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { info } from '@actions/core';
import type {
  isFeatureAvailable,
  restoreCache,
  saveCache,
} from '@actions/cache';
import type { downloadTool } from '@actions/tool-cache';
import type { Strategy } from './strategy.js';

/** The file mode that makes the binary executable. */
const EXECUTABLE_MODE = 0o755;

/** The calls that reach the Actions cache and GitHub Releases. */
export interface Client {
  /** Tells whether the runner offers the Actions cache. */
  readonly isFeatureAvailable: typeof isFeatureAvailable;
  /** Restores paths from the Actions cache. */
  readonly restoreCache: typeof restoreCache;
  /** Saves paths to the Actions cache. */
  readonly saveCache: typeof saveCache;
  /** Downloads a URL to a file. */
  readonly downloadTool: typeof downloadTool;
}

/**
 * Describes a thrown value for the log.
 * @param error - The thrown value.
 * @returns The message of the error.
 * @example
 * ```ts
 * const reason = reasonOf(new Error('offline'));
 * ```
 */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Provides a breakdance release other than the shipped one. The Actions cache
 * is tried first and GitHub Releases second. A cache failure is logged and
 * never fails the installation.
 */
export class Versioned implements Strategy {
  /**
   * Creates the strategy.
   * @param version - The breakdance release version, without a leading `v`.
   * @param asset - The name of the release asset for the runner.
   * @param cacheRoot - The folder under which the cached folder is placed. It
   * must be the same on every run, because the path is part of the cache
   * version.
   * @param client - The calls that reach the cache and GitHub Releases.
   * @example
   * ```ts
   * const strategy = new Versioned('1.8.1', 'breakdance-linux-amd64', '/tmp', client);
   * ```
   */
  constructor(
    private readonly version: string,
    private readonly asset: string,
    private readonly cacheRoot: string,
    private readonly client: Client,
  ) {}

  /**
   * Restores the release from the cache, or downloads it and saves it.
   * @returns The path of the executable binary.
   * @throws {Error} If the release is not cached and the download fails.
   * @example
   * ```ts
   * const binary = await strategy.install();
   * ```
   */
  public async install(): Promise<string> {
    const folder = path.join(this.cacheRoot, 'breakdance-bin', this.version);
    const binary = path.join(folder, this.asset);
    const key = `breakdance-${this.version}-${this.asset}`;
    await mkdir(folder, { recursive: true });
    if (!(await this.restore(folder, key))) {
      await rm(binary, { force: true });
      await this.client.downloadTool(
        `https://github.com/mridang/breakdance/releases/download/v${this.version}/${this.asset}`,
        binary,
      );
      await this.save(folder, key);
    }
    await chmod(binary, EXECUTABLE_MODE);
    return binary;
  }

  /**
   * Tries to restore the folder from the Actions cache.
   * @param folder - The folder to restore.
   * @param key - The cache key.
   * @returns True when the folder was restored.
   * @example
   * ```ts
   * const hit = await this.restore(folder, key);
   * ```
   */
  private async restore(folder: string, key: string): Promise<boolean> {
    if (!this.client.isFeatureAvailable()) {
      return false;
    }
    try {
      return (await this.client.restoreCache([folder], key)) === key;
    } catch (error) {
      info(`Could not restore breakdance from the cache: ${reasonOf(error)}`);
      return false;
    }
  }

  /**
   * Tries to save the folder to the Actions cache.
   * @param folder - The folder to save.
   * @param key - The cache key.
   * @returns A promise that resolves once the save finished or was skipped.
   * @example
   * ```ts
   * await this.save(folder, key);
   * ```
   */
  private async save(folder: string, key: string): Promise<void> {
    if (!this.client.isFeatureAvailable()) {
      return;
    }
    try {
      await this.client.saveCache([folder], key);
    } catch (error) {
      info(`Could not save breakdance to the cache: ${reasonOf(error)}`);
    }
  }
}
