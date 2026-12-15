# Breaking Changes GitHub Action

A GitHub Action that finds breaking API changes in a pull request. It compares the API documentation of the base commit with that of the head commit. It uses [`breakdance`](https://github.com/mridang/breakdance) to do so. The check fails for any breaking change.

## Features

- **Language-Aware Comparison**: Supports Java, .NET, PHP, Python, Ruby, TypeScript, Go, Rust, Swift and Dart, with the rules that `breakdance` registers for each language.
- **No Checkout Needed**: The action reads the documentation from workflow artifacts through the GitHub API, so the pull request does not have to be built or checked out.
- **Clear Results**: Each breaking change is reported as a GitHub annotation on the file where the API was declared, and the job summary lists every change with why it breaks and a link to the line. A file that is not in the repository at the head commit, such as a generated file, is shown as plain code without a link, and when more than three removed supertypes share one parent, the summary lists the first three and counts the rest.

### Why?

- **Reusability**: One action covers every project that already generates API documentation, so breaking changes are caught the same way in each repository.
- **Fast Execution**: The comparison runs on documentation that the docs workflow already built, so no extra build is needed on the pull request.

## Usage

The action needs the API documentation of both commits. The docs workflow must upload that documentation as an artifact named `docs-<sha>` on every push to `master` and on every pull request. On a pull request, `<sha>` is the head commit of the pull request, not the merge commit that `github.sha` holds. The base commit's documentation comes from its successful push run, and the head commit's documentation comes from the pull request run. You can also upload the docs as a raw tar file named `docs-<sha>.tar`, by setting `archive: false` on `actions/upload-artifact` (v7). The root of the tar must be the docs folder, and the action unpacks it before it compares the docs.

To use this action, add a second job to your docs workflow, such as `.github/workflows/docs.yml`.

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
          name: docs-${{ github.event.pull_request.head.sha || github.sha }}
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
```

The `breaking-changes` job runs only on pull requests, after the documentation for the pull request's head commit is uploaded.

### Inputs

- `language` (optional, default: the repository's main language on GitHub): The language the documentation was generated for. One of `java`, `dotnet`, `php`, `python`, `ruby`, `typescript`, `go`, `rust`, `swift` or `dart`. Set it when the documented code is not in the repository's main language.
- `workflow` (optional, default: `docs.yml`): The file name of the workflow that uploads the docs. The base commit's documentation is read from its successful push runs of this workflow.
- `path` (optional, default: `.`): The folder inside the docs artifact to compare. Use it for the `dart` and `swift` layouts, where the docs of one package sit in a subfolder.
- `source-root` (optional, default: empty): The repo folder of the documented package, such as `packages/testcontainers_core`. It is passed to `breakdance` as `--source-root`, and a path that already starts with this folder is left as it is. It is not the same as `path`, which names a folder inside the docs artifact, so do not set one from the other. Leave it empty to omit the flag.
- `breakdance-version` (optional, default: `1.8.5`): The `breakdance` release to install from GitHub, without the leading `v`. Releases before 1.8.0 do not accept `--repo-files`, and releases before 1.8.1 do not accept `--repo-files-base`, so the action leaves those options out for them.
- `github-token` (optional, default: `${{ github.token }}`): The token used to list workflow runs and download the base commit's artifacts. It needs `actions: read`.

## Outputs

None

## Supported documentation tools

The action reads the HTML or JSON that one documentation tool wrote for each language.

| Language   | Documentation tool             |
| ---------- | ------------------------------ |
| Java       | javadoc                        |
| .NET       | DocFX                          |
| PHP        | phpDocumentor                  |
| Python     | mkdocstrings-python or pdoc 15 |
| Ruby       | YARD or RDoc                   |
| TypeScript | TypeDoc                        |
| Go         | pkgsite or gopages             |
| Rust       | cargo doc                      |
| Swift      | DocC                           |
| Dart       | dart doc                       |

If the documentation was built with another tool, such as Sphinx, Doxygen or MkDocs without the Python handler, the action cannot read it. The job then fails with the error "Unable to parse the documentation", because a check that cannot read the documentation cannot find breaking changes. Build the documentation with one of the tools above.

## Getting file paths and lines

Each finding links to the file and line that declare the symbol. A symbol that was removed links to the base commit, and every other symbol links to the head commit. A finding with no file is shown without a link. How much `breakdance` can find depends on how the docs were generated.

- **Java**: Run `javadoc` with `-linksource`. Without it, findings have a file but no line. An anchor can land one line early, on an annotation directly above a method.
- **Swift**: Pass `--source-service github --source-service-base-url https://github.com/<owner>/<repo>/blob/<sha> --checkout-path <repo>` to `docc`. Without them, findings have no file. Build the base docs with the same flags as the head docs, or removed symbols get no file. DocC does not expose constant values, so constant changes are not reported.
- **TypeScript monorepo**: Run `typedoc` with `--basePath .` and set the `source-root` input to the package folder. Otherwise the paths are ambiguous and findings have no file.
- **DocFX**: The repository needs a git remote or `_gitContribute`, and `_disableGitFeatures` must not be set. Otherwise findings have no file.
- **Python (pdoc)**: Findings have a file but never a line number.
- **Dart**: A finding has a file only when `dartdoc` links to the source. Set `dartdoc: linkToSource` (not `linkTo`) in each package's `dartdoc_options.yaml` with a `uriTemplate` such as `https://github.com/<owner>/<repo>/blob/%r%/%f%#L%l%`, and replace `%r%` with the head commit sha before `dart doc` runs, because `dartdoc` fails without a revision.
- **Go**: A constant may have no file.
- **PHP**: `phpDocumentor` prefers docblock types, so a native type change is reported only when the `@param` or `@return` docblock changes too. Classes marked `@internal` are left out of the docs, so changes to them are not seen.
- **Private repositories**: The token also needs `contents: read`, otherwise the file list cannot be fetched, links are kept unchecked and DocFX paths can be wrong.

## Results

- **No breaking changes**: The check passes.
- **Breaking change found**: The check fails with the message `Breaking change found.`, and each change is annotated on its file.
- **The check could not run**: The check fails with the message `The check could not run.`, and the log shows why.
- **No docs for the base commit**: The check passes with a warning, because there is nothing to compare against.
- **No docs for the head commit**: The check fails, because the docs workflow did not upload the documentation for the pull request.
- **Events other than `pull_request`**: The action skips the comparison and emits a notice.

## Known Issues

- **Linux only**: `breakdance` is published for Linux on `x64` and `arm64`. The action fails on macOS and Windows runners, so run it on `ubuntu-latest` or another Linux runner.
- **Same run only**: The head commit's docs are read from the current workflow run. The docs job must therefore run in the same run as the pull request.
- **Base docs must exist**: The base commit needs a successful push run of the docs workflow that uploaded its `docs-<sha>` artifact. Without it, the check passes with a warning and compares nothing.
- **Release commits that skip CI**: A commit marked `[skip ci]` has no docs. A pull request based on such a commit compares nothing until the next push to `master` runs the docs workflow. This is not supported.

## Useful links

- **[breakdance](https://github.com/mridang/breakdance):** The tool this action runs to compare the API documentation.
- **[Storing workflow data as artifacts](https://docs.github.com/en/actions/using-workflows/storing-workflow-data-as-artifacts):** How the docs workflow uploads the documentation that this action reads.
- **[GitHub Actions Documentation](https://docs.github.com/en/actions):** The official documentation for GitHub Actions.

## Contributing

If you have suggestions for how this app could be improved, or
want to report a bug, open an issue—we'd love all and any
contributions.

## License

Apache License 2.0 © 2025 Mridang Agarwalla
