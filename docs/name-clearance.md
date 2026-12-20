# Name clearance — Skott

Record for story E01-S01 (AC1, and the AC4 tree scan). Each probe below
was run on **2026-12-21** from the maintainer machine. Re-run the exact
`curl` commands listed here and compare the HTTP status codes.

Interpretation used throughout: **HTTP 404 = the name/id is not
registered at that registry, so it is free to claim** (subject to the
trademark note below). **HTTP 200 = the name already exists** and must
not be used.

## Registry probes (2026-12-21)

| # | Name | URL checked | HTTP status (2026-12-21) | Result |
|---|---|---|---|---|
| 1 | npm scope `@skott-lang` | `https://registry.npmjs.org/-/org/skott-lang/package` | 404 | Free to claim. No organisation named `skott-lang` exists on npm. |
| 2 | npm package `@skott-lang/cli` | `https://registry.npmjs.org/@skott-lang%2fcli` | 404 | Free. The intended CLI package name `@skott-lang/cli` (bin `skott`) is unclaimed. |
| 3 | GitHub org `skott-lang` | `https://api.github.com/orgs/skott-lang` | 404 | Free to claim. No GitHub organisation named `skott-lang` exists yet; claiming it is AC2 (waits on the owner). |
| 4 | NuGet id `skott` | `https://api.nuget.org/v3-flatcontainer/skott/index.json` | 404 | Free. No NuGet package with id `skott` exists. |
| 5 | PyPI `skott` | `https://pypi.org/pypi/skott/json` | 404 | Free. No PyPI project named `skott` exists. |
| 6 | Unscoped npm `skott` | `https://registry.npmjs.org/skott` | 200 | **Taken (R13).** The unscoped npm package `skott` already exists, so the project must not use the unscoped name; the CLI ships as `@skott-lang/cli` with bin `skott`. |

## Re-run commands

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/-/org/skott-lang/package
curl -s -o /dev/null -w '%{http_code}\n' 'https://registry.npmjs.org/@skott-lang%2fcli'
curl -s -o /dev/null -w '%{http_code}\n' https://api.github.com/orgs/skott-lang
curl -s -o /dev/null -w '%{http_code}\n' https://api.nuget.org/v3-flatcontainer/skott/index.json
curl -s -o /dev/null -w '%{http_code}\n' https://pypi.org/pypi/skott/json
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/skott
```

Expected on a re-run today: rows 1–5 print `404` (free to claim);
row 6 prints `200` (the unscoped `skott` already exists, R13). A row
that flips from 404 to 200 means someone has claimed the name since
2026-12-21 — re-check before claiming.

## Basic trademark search (2026-12-21)

Scope of this pass: a basic web search only. It is **not** a legal
clearance opinion.

What was checked, and what was found:

- **USPTO Trademark Search** (`https://tmsearch.uspto.gov/search/search-results`):
  the search page itself returned HTTP 200 on 2026-12-21, but it is a
  JavaScript application; no machine-readable results were retrievable
  from this host (a direct API probe returned `MethodNotAllowed`). No
  USPTO record for `SKOTT` was confirmed either way by this pass.
- **WIPO Global Brand Database** (`https://www.wipo.int/web/global-brand-database`):
  HTTP 200 on 2026-12-21; likewise a JavaScript application with no
  retrievable results from this host. No WIPO record for `SKOTT` was
  confirmed either way by this pass.
- **EUIPO eSearch** (`https://euipo.europa.eu/eSearch/`): unreachable
  from this host on 2026-12-21 (`curl` returned `000`, exit 56). No
  EUIPO result either way.
- **General web search** for `"skott" trademark` (Bing, 2026-12-21):
  the top results were unrelated pages (search engines tokenised the
  query against other words); no live `SKOTT` software trademark
  surfaced in that pass.

Conclusion of this basic pass: **inconclusive**. Nothing in the
retrievable results shows a conflicting `SKOTT` mark for software, but
the USPTO, WIPO and EUIPO databases could not be queried for actual
records from this host.

[NEEDS: full trademark clearance — manual SKOTT searches in the USPTO,
EUIPO and WIPO databases (software classes) by qualified counsel,
before the name is used publicly at launch.]

## AC4 — no copied upstream paths in the tree (2026-12-21)

Verified on 2026-12-21: the following command prints nothing (exit
status of the `grep` pipeline is "no match"):

```bash
git ls-files | grep -E '^(rattle|antt|x86-model)/'
```

Result recorded 2026-12-21: **no output** — no `rattle/`, `antt/` or
`x86-model/` paths are tracked in this repository (R09; the project
redistributes none of the upstream tree). The corpus lock scan from
AC4's extension runs in the corpus story, once `corpus/` exists.
