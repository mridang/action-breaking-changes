/**
 * @file Provides the breakdance binary that is shipped inside the action.
 */
import { chmod, copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Strategy } from './strategy.js';

/** The file mode that makes the binary executable. */
const EXECUTABLE_MODE = 0o755;

/**
 * Provides the breakdance release that ships inside the action. It reads only
 * local files, so it works without network access.
 */
export class Prebuilt implements Strategy {
  /**
   * Creates the strategy.
   * @param asset - The name of the release asset for the runner.
   * @param sourceDir - The folder that holds the shipped binaries.
   * @param workDir - The folder that receives the executable copy.
   * @example
   * ```ts
   * const strategy = new Prebuilt('breakdance-linux-amd64', './dist/bin', '/tmp/work');
   * ```
   */
  constructor(
    private readonly asset: string,
    private readonly sourceDir: string,
    private readonly workDir: string,
  ) {}

  /**
   * Copies the shipped binary into the work folder and makes it executable.
   * @returns The path of the executable binary.
   * @throws {Error} If the action does not contain the binary.
   * @example
   * ```ts
   * const binary = await strategy.install();
   * ```
   */
  public async install(): Promise<string> {
    const binary = path.join(this.workDir, this.asset);
    await mkdir(this.workDir, { recursive: true });
    await copyFile(path.join(this.sourceDir, this.asset), binary);
    await chmod(binary, EXECUTABLE_MODE);
    return binary;
  }
}
