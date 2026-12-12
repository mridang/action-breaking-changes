/**
 * @file Semantic-release configuration that publishes the action, rebuilds the
 * bundle and commits the release metadata.
 */
// noinspection JSUnusedGlobalSymbols
export default {
  plugins: [
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator',
    [
      '@semantic-release/exec',
      {
        prepareCmd: 'npm run build',
      },
    ],
    [
      '@semantic-release/github',
      {
        assets: ['action.yml', 'dist/**'],
      },
    ],
    [
      '@semantic-release/git',
      {
        assets: ['package.json', 'package-lock.json', 'dist'],
        message:
          // eslint-disable-next-line no-template-curly-in-string -- semantic-release expands this template itself
          'chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
      },
    ],
    'semantic-release-major-tag',
  ],
  repositoryUrl: 'git+https://github.com/mridang/action-breaking-changes.git',
};
