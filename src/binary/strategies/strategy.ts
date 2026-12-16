/**
 * @file The contract shared by the ways of obtaining the breakdance binary.
 */

/**
 * A way of putting an executable breakdance binary on the runner. Callers
 * depend only on this contract, and never on where the binary comes from.
 */
export interface Strategy {
  /**
   * Makes the breakdance binary available on the runner.
   * @returns A promise of the absolute path of the executable binary.
   * @throws {Error} If the binary cannot be obtained.
   * @example
   * ```ts
   * const binary = await strategy.install();
   * ```
   */
  install: () => Promise<string>;
}
