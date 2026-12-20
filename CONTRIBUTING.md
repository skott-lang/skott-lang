# Contributing to Skott

Thanks for your interest in contributing. This guide covers the rules
that every pull request must satisfy; project-specific build and test
commands live in the README and the package manifests.

## Before you start

- Open an issue first for anything larger than a small fix, so the work
  is not duplicated.
- Read `CODE_OF_CONDUCT.md` — participation in this project is governed
  by it.

## Developer Certificate of Origin (DCO) sign-off

Every commit must carry a **DCO sign-off**. By signing off, you certify
the Developer Certificate of Origin (https://developercertificate.org/):
the contribution is yours to license under the project's licence, and
you have the right to submit it.

Add the sign-off with git's `-s` flag when you commit:

```bash
git commit -s -m "your commit message"
```

That appends a trailer like:

```text
Signed-off-by: Your Name <you@example.com>
```

Use the name and email you actually contribute under. Commits without a
`Signed-off-by` trailer fail the DCO check and cannot be merged. If you
forgot, amend the commit (`git commit --amend -s --no-edit`) or add the
trailer with `git interpret-trailers` before pushing.

There is no copyright assignment: you keep your copyright, and your
contribution is licensed under Apache-2.0 (see `LICENSE` and
`docs/LICENSING.md`).

## AI-assisted contributions

AI-assisted PRs allowed when a human takes responsibility: you may use
AI coding assistants to draft code, tests, and documentation, provided
a human contributor reviews the result, understands it, verifies it
builds and passes the test suite, and submits it under their own name
with a DCO sign-off. The human submitter is responsible for the whole
contribution — including licence compliance, correctness, and anything
the assistant produced. Do not submit unreviewed machine output, and do
not paste secrets or private code into an assistant.

If a PR was substantially drafted with an AI assistant, say so briefly
in the PR description so reviewers know where to look first.

AI agents must not pass `--unsafe-no-sandbox` (or any equivalent unsandboxed
compiler invocation): the interim flag requires a human typing `yes` on a
TTY (INTERIM-UNSAFE, E02-S07). Agents always use the sandboxed path, or stop
and ask the human operator.

## Pull requests

1. Branch from `main`; keep the change focused on one topic.
2. Sign off every commit (`git commit -s`).
3. Make sure the build and the tests pass locally before pushing, using
   the commands in the README.
4. Fill in the pull request template: what changed, why, and how you
   verified it (commands run and their results).
5. Expect review; address feedback in additional signed-off commits or
   by amending and force-pushing your branch before merge.

Violations of the Code of Conduct can be reported as described in
`CODE_OF_CONDUCT.md`.

## Licence

By contributing, you agree that your contribution is licensed under the
Apache License, Version 2.0, as stated in `LICENSE`, unless the file or
directory you touched states a different licence (site prose is
CC BY 4.0 — see `docs/LICENSING.md`).
