/**
 * @file Names the breakdance release asset for a platform and architecture.
 */

/** The release asset suffix for each supported Linux CPU architecture. */
const ARCHITECTURES: ReadonlyMap<string, string> = new Map([
  ['x64', 'amd64'],
  ['arm64', 'arm64'],
]);

/**
 * Builds the release asset name for the runner's platform.
 * @param platform - The operating system name as Node reports it.
 * @param arch - The CPU architecture as Node reports it.
 * @returns The name of the breakdance release asset.
 * @throws {Error} If breakdance is not published for the platform or the
 * architecture.
 * @example
 * ```ts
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
