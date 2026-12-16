/**
 * @file Tests for choosing how the breakdance binary is obtained.
 */
import os from 'node:os';
import { describe, expect, test } from '@jest/globals';
import {
  binaryStrategyFor,
  PREBUILT_VERSION,
} from '../../src/binary/install-breakdance.js';
import { PrebuiltBinaryStrategy } from '../../src/binary/prebuilt-binary-strategy.js';
import { VersionBinaryStrategy } from '../../src/binary/version-binary-strategy.js';

describe('binaryStrategyFor', () => {
  test.each([
    [PREBUILT_VERSION, PrebuiltBinaryStrategy],
    ['1.5.3', VersionBinaryStrategy],
    ['99.0.0', VersionBinaryStrategy],
  ])('uses the right strategy for %s', (version, strategy) => {
    expect(
      binaryStrategyFor(version, 'breakdance-linux-amd64', os.tmpdir()),
    ).toBeInstanceOf(strategy);
  });
});
