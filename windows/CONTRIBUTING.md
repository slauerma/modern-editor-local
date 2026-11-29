# Contributing

Keep changes focused and describe the user-visible problem, the resulting
behavior, and how you checked it. Use synthetic papers when reporting bugs or
adding examples. Follow [SECURITY.md](SECURITY.md) for possible vulnerabilities.

## Development checks

Work in the `windows` directory. Follow [Windows setup](docs/SETUP.md) to install its locked dependencies. Run the following checks there.

```sh
npm run typecheck
npm run build
```

On Windows, open a disposable paper and check the feature you changed. For changes to shared editor code, the full offline suite (`npm test`) uses macOS test utilities. Compiler integration tests (`npm run test:compile`) use MacTeX. These checks can run on macOS from the Windows fork. The main application's CI runs from the repository root. See [Testing](TESTING.md) for test prerequisites and Windows validation scope.

## Files and dependencies

The repository uses a source allowlist in `.gitignore`. Review that list when
adding a new top-level file or script. Keep actual papers, credentials, sidecars,
runtime folders, test output, compiled documents, and recordings out of commits.
Inspect the staged diff and filenames before submitting; do not use force-add
to bypass an unexpected ignore rule without reviewing why the rule exists.

For dependency changes, preserve exact versions and the lockfile, audit the
updated dependency tree, and run `npm run notices` after installing the selected
dependencies. Review the generated notices and preserve `dist/licenses/` with
any distributed build. A clean advisory audit is not a guarantee of dependency
safety.

Original source and documentation contributions use this project's
[MIT license](LICENSE). Add only material you have the right to contribute, and
retain the notices for third-party material. Media needs its own provenance and
permission review; the project's source license does not establish those rights.

Update the relevant user guide when behavior or setup changes, and record
notable changes in [CHANGELOG.md](CHANGELOG.md). This folder distributes the Windows application as source.
