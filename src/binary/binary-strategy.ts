/**
 * @file The contract shared by the ways of obtaining the breakdance binary.
 */

/** A way of putting an executable breakdance binary on the runner. */
export interface BinaryStrategy {
  /**
   * Makes the breakdance binary available on the runner.
   * @returns The path of the executable binary.
   */
  install: () => Promise<string>;
}
