/**
 * @file Knip configuration that declares the entry points and the dependencies
 * knip should not report as unused.
 */
export default {
  ignoreDependencies: [/^@semantic-release\//u],
};
