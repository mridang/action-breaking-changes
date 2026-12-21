# Breaking Changes GitHub Action

A GitHub Action that finds breaking API changes in a pull request. It compares the API documentation of the base commit with that of the head commit. It uses [`breakdance`](https://github.com/mridang/breakdance) to do so. The check fails for any breaking change.

## Features

- **Language-Aware Comparison**: Supports Java, .NET, PHP, Python, Ruby, TypeScript, Go, Rust, Swift and Dart, with the rules that `breakdance` registers for each language.
- **No Checkout Needed**: The action reads the documentation from workflow artifacts through the GitHub API, so the pull request does not have to be built or checked out.
- **Clear Results**: Each breaking change is reported as a GitHub annotation on the file where the API was declared, and the job summary lists every change with why it breaks and a link to the line. Every row has a link, and when more than three removed supertypes share one parent, the summary lists the first three and counts the rest.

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
- `breakdance-version` (optional, default: the release shipped inside the action): The `breakdance` release to use, without the leading `v`. The default release is part of the action and is not downloaded. Any other release is downloaded from GitHub and saved in the GitHub Actions cache. GitHub scopes a cache that a pull request saves to that pull request, so another pull request downloads the release again. Releases before 1.8.0 do not accept `--repo-files`, and releases before 1.8.1 do not accept `--repo-files-base`, so the action leaves those options out for them.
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

Scala and other JVM languages are not supported, so scaladoc and Dokka output cannot be read. If GitHub reports the repository's language as one of them and the `language` input is empty, the job fails with a message that names the reported language. Setting `language: java` does not help, because breakdance finds no javadoc class pages and the job fails.

## Getting file paths and lines

Each finding links to the file and line that declare the symbol. A symbol that was removed links to the base commit, and every other symbol links to the head commit. When `breakdance` can only locate the enclosing type, the link says so, such as `in src/foo.rs:12`, and when it can only locate the file, the link has no line. A file that is not in the repository at its commit, such as a generated file, links to the deepest folder of its path that is. A Go finding with no file links to the folder of its package, and any other finding with no file or no such folder links to the repository at that commit. How much `breakdance` can find depends on how the docs were generated.

- **Java**: Run `javadoc` with `-linksource`, so that links and annotations can point at real source lines. Without it, findings have a file but no line. An anchor can land one line early, on an annotation directly above a method. Upload the javadoc output folder as the root of `docs-<sha>.tar`. For an Android or library project whose dependencies are not on the classpath, add `--ignore-source-errors`, otherwise `javadoc` stops with `cannot find symbol` and uploads nothing. A type that `javadoc` cannot resolve is shown unqualified in the summary, such as `JSONArray` and not `org.json.JSONArray`. A removed class also lists each of its members as its own row.

  ```yaml
  - name: Generate the API docs
    run: javadoc -quiet -Xdoclint:none -linksource --ignore-source-errors -encoding UTF-8 -d build/docs @build/sources.txt

  - name: Upload the docs
    uses: actions/upload-artifact@v7
    with:
      name: docs-${{ github.event.pull_request.head.sha || github.sha }}.tar
      path: build/docs
      archive: false
  ```

- **Swift**: Pass `--source-service github --source-service-base-url https://github.com/<owner>/<repo>/blob/<sha> --checkout-path <repo>` to `docc`. Without them, findings have no file. Build the base docs with the same flags as the head docs, or removed symbols get no file. DocC does not expose constant values, so constant changes are not reported. When the Swift package sits in a subfolder, such as `Packages/IPWidgetKit`, `--checkout-path` must still be the root of the repository. When the swift-docc-plugin builds several targets into one output path, it writes one archive per target, so set `path` to `<Target>.doccarchive/data` and run the action once for each target, for example with a matrix. If the package imports Apple frameworks such as MapKit or WidgetKit, run `generate-docs` on a macOS runner and keep `breaking-changes` on Linux.

  ```yaml
  breaking-changes:
    needs: generate-docs
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    strategy:
      matrix:
        target: [IPResolver, NetworkMonitoring]
    steps:
      - uses: mridang/action-breaking-changes@v1
        with:
          language: swift
          path: ${{ matrix.target }}.doccarchive/data
  ```

- **TypeScript**: One `typedoc` run over a monorepo with `entryPointStrategy: packages` and `--basePath .` gives every finding the right file and line, grouped by package name in the summary, and needs no `source-root`. Leave the input empty for this layout. Use `source-root` only when the docs describe a single package that sits in a subfolder, together with `--basePath .`. Otherwise the paths are ambiguous and findings have no file. A symbol that one package re-exports links to the declaring file, not to the index. A removed symbol is annotated at line 0 of its file, because the line in the base commit has no meaning at the head commit.
- **DocFX**: The repository needs a git remote or `_gitContribute`, and `_disableGitFeatures` must not be set. Otherwise findings have no file.
- **Python (mkdocstrings-python)**: Set `show_source: true` in the handler options. The pages then carry the source path of each object, and without it no finding has a file. Set `show_if_no_docstring: true` as well, because mkdocstrings hides a member without a docstring by default, so a changed field value or a removed field is not seen. In one repository this turned 9 findings into 18. mkdocstrings-python emits no line numbers unless Pygments is installed in the environment that builds the docs, so install Pygments next to mkdocstrings. When `mkdocs` runs from the checkout folder with the repository root as its search path, the pages print the folder name in front of a top-level module, such as `my-aws/compute.py`, and the action matches that to `compute.py` in the repository root.
- **Python (pdoc)**: Findings have a file but never a line number. The package must be importable when `pdoc` runs, so a Django app needs `django.setup()` before it, for example with a small script that calls it and then runs `pdoc`. This is a limit of `pdoc`, not of the action.
- **Dart**: A finding has a file only when `dartdoc` links to the source. Set `dartdoc: linkToSource` (not `linkTo`) in each package's `dartdoc_options.yaml` with a `uriTemplate` such as `https://github.com/<owner>/<repo>/blob/%r%/%f%#L%l%`, and replace `%r%` with the head commit sha before `dart doc` runs, because `dartdoc` fails without a revision. In a monorepo, set `root` to the repository root, such as `root: '../..'` for `packages/<name>/dartdoc_options.yaml`, otherwise the links lose the `packages/<name>/` prefix. Set `source-root` to `packages/<name>` and run the action once for each package.
- **Rust**: Run `cargo doc --no-deps --workspace --lib --locked`, then `tar -cf docs-<sha>.tar -C target/doc .`, so that the crate folders sit at the root of the artifact and no `path` is needed. A workspace with several library crates gives one package per crate and module in the summary. A crate with only a binary (`src/main.rs` and no `lib.rs`) needs `--document-private-items` instead of `--lib`, because `cargo doc` otherwise writes no API for it. A removed struct field or enum variant links to the line of the type that owns it, labelled as enclosing, because rustdoc carries no source line for them. A module that one crate re-exports from another is listed under both crates.

  ```yaml
  - name: Generate the API docs
    run: |
      cargo doc --no-deps --workspace --lib --locked
      tar -cf "docs-${SHA}.tar" -C target/doc .
    env:
      SHA: ${{ github.event.pull_request.head.sha || github.sha }}
  ```

- **Go**: Generate the docs with `gopages` and put its output at the root of the artifact: run `go run github.com/johnstarich/go/gopages@v0.1.29 -out build/docs`, then `tar -cf docs-<sha>.tar -C build/docs .`. Packages under `internal/` and `package main` are not part of the compared API, so a module that keeps its code under `internal/` and exposes one small public package gets findings only for that package. A constant whose package folder holds several non-test Go files links to that folder, and a struct field links to the file without a line, because `gopages` writes no source line for either. A removed struct also lists each of its methods as its own row, so one removed type can fill the summary.
- **PHP**: `phpDocumentor` skips a PHP script that has no `.php` extension, and prints "Your documentationset seems to be empty!" when nothing else is left. Give the script a `.php` extension, or leave it out of the documented files. `phpDocumentor` prefers docblock types, so a native type change is reported only when the `@param` or `@return` docblock changes too. Classes marked `@internal` are left out of the docs, so changes to them are not seen.
- **Private repositories**: The token also needs `contents: read`, otherwise the file list cannot be fetched, links are kept unchecked and DocFX paths can be wrong.

## Results

- **No breaking changes**: The check passes.
- **Breaking change found**: The check fails with the message `Breaking change found.`, and each change is annotated on its file. GitHub keeps only the first 10 error annotations of a step, so when a pull request has more than 10 findings, the others have no annotation on the files tab. The action does not turn them into warnings, because GitHub also keeps only 10 warning annotations per step. The job summary and the log list every finding.
- **The check could not run**: The check fails with the message `The check could not run.`, and the log shows why.
- **No docs for the base commit**: The action looks at the 10 commits before the base commit and compares the docs of the nearest one that has them, and the log names that commit. This covers a release commit that skips CI. When none of them has docs, the check passes with a loud warning, because there is nothing to compare against and a failure would block the pull request that adds the docs workflow. Treat that warning as a failed check everywhere else.
- **No docs for the head commit**: The check fails, because the docs workflow did not upload the documentation for the pull request.
- **Events other than `pull_request`**: The action skips the comparison and emits a notice.

## Known Issues

- **Linux only**: `breakdance` is published for Linux on `x64` and `arm64`. The action fails on macOS and Windows runners, so run it on `ubuntu-latest` or another Linux runner.
- **Same run only**: The head commit's docs are read from the current workflow run. The docs job must therefore run in the same run as the pull request.
- **Base docs must exist**: The base commit, or one of the 10 commits before it, needs a successful push run of the docs workflow that uploaded its `docs-<sha>` artifact. Without it, the check passes with a warning and compares nothing.
- **Release commits that skip CI**: A commit marked `[skip ci]` has no docs, so the docs of the nearest earlier commit are used. Changes merged between the two can be reported again.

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
