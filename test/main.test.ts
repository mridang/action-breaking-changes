/**
 * @file Tests that the action entrypoint in src/main.ts can be imported.
 */
import { expect, test } from '@jest/globals';
import { withEnvVariables } from './helpers/with-env-variables.js';

describe('main entrypoint', () => {
  test('the main entrypoint module can be imported and awaited', async () =>
    withEnvVariables(
      { INPUT_LANGUAGE: 'typescript', GITHUB_EVENT_NAME: 'push' },
      async () => {
        // noinspection ES6PreferShortImport
        const entrypoint = await import('../src/main.js');
        await expect(entrypoint.default).resolves.toBeUndefined();
      },
    )());
});
