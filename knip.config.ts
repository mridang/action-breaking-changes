/**
 * @file Knip configuration that declares the entry points and the dependencies
 * knip should not report as unused.
 */
export default {
  entry: ['src/main.ts'],
  ignoreDependencies: [/^@semantic-release\//u, 'semantic-release-major-tag'],
};
