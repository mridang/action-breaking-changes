/**
 * @file Tests for choosing how the breakdance binary is obtained.
 */
import os from 'node:os';
import { describe, expect, test } from '@jest/globals';
import { Factory } from '../../src/binary/factory.js';
import { Prebuilt, Versioned } from '../../src/binary/strategies/index.js';

describe('Factory', () => {
  test.each([
    [Factory.prebuiltVersion, Prebuilt],
    ['1.5.3', Versioned],
    ['99.0.0', Versioned],
  ])('uses the right strategy for %s', (version, strategy) => {
    expect(
      new Factory(os.tmpdir()).create(version, 'linux', 'x64'),
    ).toBeInstanceOf(strategy);
  });

  test('refuses a platform that breakdance is not released for', () => {
    expect(() =>
      new Factory(os.tmpdir()).create(Factory.prebuiltVersion, 'darwin', 'x64'),
    ).toThrow('breakdance is only released for Linux');
  });
});
