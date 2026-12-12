# Contributing to Raphael

Thank you for helping. Every bug report, fix and clearer sentence makes Raphael better for everyone who uses it.

## Ways to contribute

- **Report a bug** you met on the latest release.
- **Suggest a feature** or a change in how something works. Open an issue first, so the design is agreed before
  the code is written.
- **Fix a bug or improve the documentation.** These are welcome as pull requests without an issue first.
- **Improve a translation.** The interface strings live in `app/src/main/i18n/`, one file per language.

A vulnerability is reported privately, as [SECURITY.md](SECURITY.md) describes, never in an issue or a pull
request.

## Reporting a bug

Search the [issues](https://github.com/Jheng-Kai/Raphael/issues) first, and confirm the bug on the
[latest release](https://github.com/Jheng-Kai/Raphael/releases/latest). Then open a
[bug report](https://github.com/Jheng-Kai/Raphael/issues/new?template=bug_report.yml) with:

- what happened, with the error text or a screenshot when there is one;
- the fewest steps that trigger it, and what you expected instead;
- the Raphael version (shown in About), your operating system, and the model source when a member's reply or a
  tool is involved.

Leave out keys, passwords and private messages.

## Development setup

Follow [Build from source](README.md#build-from-source), then turn on the repository's git hooks once per clone:

```sh
git config core.hooksPath .githooks
```

[Project layout](README.md#project-layout) shows where the UI, the shell and the core live.

## How the project is written

- English, in code, commit messages and pull requests.
- Code carries no comments and no docstrings, only tool directives and license notices. Names, tests and the
  product rules say what the code does.
- Behaviour is written down as [product rules](.agents/product/RULES.md), and each rule names the test that
  proves it. A change in behaviour changes its rule and its test in the same pull request.
- Words on screen are named by their i18n key in rules, issues and pull requests.

## Checks

From `app/`:

```sh
npm run verify -- --changed
```

It works out from git what the branch changed and runs the TypeScript check, the tests related to the changed
files, the repository's rule tests and the publishing check. [AGENTS.md](AGENTS.md), under "Test what changed",
says what a change calls for beyond that. CI runs the suites of the layers a pull request reaches, and a pull
request merges only when CI is green on its exact commit.

## Sending a pull request

- One logical change per pull request, on a branch cut from `main`.
- Commit subjects and the pull request title follow `type(scope): summary`: imperative, at most 72 characters,
  for example `fix(speech): speak a reply sentence by sentence`. The types are `feat`, `fix`, `perf`,
  `refactor`, `docs`, `test`, `chore`, `ci` and `build`.
- Fill in the pull request template: what changes and why, the rules touched, the checks that ran with their
  exits, and what was not verified.
- The repository is public. Describe the product and the change only, with made-up data in every example.
  [open-pr](.agents/skills/open-pr/SKILL.md) holds the full rules, and the git hooks and CI check them.

A maintainer reviews each pull request and may ask for changes before it merges.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
