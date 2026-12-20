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

Scope of this pass: a basic search of trademark records via publicly
available aggregator records. It is **not** a legal clearance opinion.
Records below were retrieved 2026-12-21; each entry cites its source URL.

Findings for the mark `SKOTT`:

1. **USPTO serial 87789403 — SKOTT (NOCA Consulting Ltd), class 28
   (weight-lifting equipment): DEAD, abandoned 2019-01-23.**
   https://www.trademarkelite.com/trademark/trademark-detail/87789403/SKOTT
2. **USPTO serial 79199771 / reg. 5319473 — SKOTT (1SKOTT AB), class 33
   (alcoholic beverages): CANCELLED (Section 71) 2024-05-17.**
   https://www.trademarkia.com/skott-79199771
3. **WIPO international registration 1326983 — SKOTT (1SKOTT AB),
   class 33: DEAD.**
   https://www.trademarkelite.com/wipo/trademark/trademark-detail/1326983/SKOTT
4. **EUTM 015592711 — SKOTT figurative (1SKOTT AB), class 33 (alcoholic
   beverages): registered 2016-10-14, expiry notification 2025-12-01
   (renewal status unknown).**
   https://www.trademarkelite.com/europe/trademark/trademark-detail/015592711/SKOTT
5. **CIPO (Canada) 1507758 / TMA829875 — SKOTT (NOCA Consulting Ltd):
   REGISTERED to 2027-08-14.** Goods are fitness equipment (free
   weights, bench, bike, sport head protection, gloves, bags, towel);
   the classification data lists Nice 9 (for the protective helmet),
   18, 24, 28 — no software goods.
   https://ised-isde.canada.ca/cipo/trademark-search/1507758

Conclusion: no live SKOTT mark for software or computer services
(classes 9 software / 42) found. The live marks cover alcohol (EU) and
fitness goods (CA), different goods and channels. The US and WIPO
records found are dead/cancelled.

[NEEDS: formal clearance by counsel recommended before a commercial launch; no blocking mark found in software classes 9/42]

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
