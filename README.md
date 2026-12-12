# Breaking Changes GitHub Action

A GitHub Action that finds breaking API changes in a pull request. It compares the API documentation of the pull request's base commit with the documentation of its head commit, using [`breakdance`](https://github.com/mridang/breakdance), and fails the check when a change would break callers.

## Features

- **Language-Aware Comparison**: Supports Java, .NET, PHP, Python, Ruby, TypeScript, Go, Rust, Swift and Dart, with the rules that `breakdance` registers for each language.
- **No Checkout Needed**: The action reads the documentation from workflow artifacts through the GitHub API, so the pull request does not have to be built or checked out.
- **Clear Results**: Each breaking change is reported as a GitHub annotation on the file where the API was declared.

### Why?

- **Reusability**: One action covers every project that already generates API documentation, so breaking changes are caught the same way in each repository.
- **Fast Execution**: The comparison runs on documentation that the docs workflow already built, so no extra build is needed on the pull request.

## Usage

The action needs the API documentation of both commits. The docs workflow must upload that documentation as an artifact named `docs-<sha>` on every push to `master` and on every pull request. The base commit's documentation comes from its successful push run, and the head commit's documentation comes from the pull request run.

Add a second job to your docs workflow (e.g., `.github/workflows/docs.yml`).

```yaml
name: Docs

on:
  push:
    branches:
      - master
  pull_request:

permissions:
  contents: read

jobs:
  generate-docs:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout code
        uses: actions/checkout@v5

      - name: Generate the API docs
        run: npm run docs

      - name: Upload the docs
        uses: actions/upload-artifact@v4
        with:
          name: docs-${{ github.sha }}
          path: docs

  breaking-changes:
    needs: generate-docs
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      actions: read # Required to download the docs of the base commit.
    steps:
      - name: Find breaking changes
        uses: mridang/action-breaking-changes@v1
        with:
          language: typescript
```

The `breaking-changes` job runs only on pull requests, after the documentation for the pull request's head commit is uploaded.

## Inputs

- **`language`** (required): The language the documentation was generated for. One of `java`, `dotnet`, `php`, `python`, `ruby`, `typescript`, `go`, `rust`, `swift` or `dart`.
- **`workflow`** (optional, default: `docs.yml`): The file name of the workflow that uploads the docs. The base commit's documentation is read from its successful push runs of this workflow.
- **`path`** (optional, default: `.`): The folder inside the docs artifact to compare. Use it for the `dart` and `swift` layouts, where the docs of one package sit in a subfolder.
- **`breakdance-version`** (optional, default: `1.5.3`): The `breakdance` release to install from GitHub, without the leading `v`.
- **`github-token`** (optional, default: `${{ github.token }}`): The token used to list workflow runs and download the base commit's artifacts. It needs `actions: read`.

## Outputs

None

## Results

- **No breaking changes**: The check passes.
- **Breaking change found**: The check fails with the message `Breaking change found.`, and each change is annotated on its file.
- **The check could not run**: The check fails with the message `The check could not run.`, and the log shows why.
- **No docs for the base commit**: The check passes with a warning, because there is nothing to compare against.
- **No docs for the head commit**: The check fails, because the docs workflow did not upload the documentation for the pull request.
- **Events other than `pull_request`**: The action skips the comparison and emits a notice.

## Platform

`breakdance` is published for Linux on `x64` and `arm64`, so the action runs on `ubuntu-latest` and on other Linux runners.

## Contributing

Please open an issue before sending a pull request, so the change can be agreed first.

## License

Apache-2.0. See [LICENSE](LICENSE).
