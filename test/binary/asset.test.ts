/**
 * @file Tests for the naming of the breakdance release assets.
 */
import { describe, expect, test } from '@jest/globals';
import { breakdanceAssetName } from '../../src/binary/asset.js';

describe('breakdanceAssetName', () => {
  test.each([
    ['x64', 'breakdance-linux-amd64'],
    ['arm64', 'breakdance-linux-arm64'],
  ])('maps linux %s to %s', (arch, asset) => {
    expect(breakdanceAssetName('linux', arch)).toBe(asset);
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
