PASS

# M3 gate — `skott mcp` stdio server (E03-S07)

Implementation: `packages/mcp/src/server.ts` (`createSkottMcpServer`,
`runSkottMcpStdio`) over the SDK's `McpServer` + `StdioServerTransport`;
the CLI registers the `mcp` subcommand in `packages/cli/src/index.ts`
(`runMcpCommand`) and injects the real runners — `coreCheck`/`coreBuild`
over `prepareSources` + `mapAdapterDiagnostic` (the CLI check pipeline),
`coreStartJob` for detached `wait:false` runs, policy-sandbox `getJob`
for `skott_get_job`, and a lazy AnTT index (`ensureAnttIndex`, built on
first lookup only) for `skott_lookup_lemma`. Read-tier tools are the
E03-S06 `read-tools.ts` functions behind the same envelope. Eight tools
ship (`skott_translate` stays schema-frozen but unlisted until E08).
New protocol schemas (E03-S07, additive): `McpHandshakeSchema`,
`CheckInput/OutputSchema`, `BuildInput/OutputSchema`,
`CheckRow/ColumnOutputSchema` in `packages/protocol/src/index.ts`.

## AC evidence (local tests, `packages/mcp/test/server.test.ts`)

- AC1: `tools/list` returns the 8 shipped tools with zod-derived
  `inputSchema`/`outputSchema`, compared byte-for-byte against
  `packages/mcp/test/tools-snapshot.json`. The `initialize` result
  carries `{skottVersion, schemaVersion, compilerRev, edition,
  capabilities}` at top level (plus `protocolVersion`/`serverInfo`);
  the SDK client schema strips unknown `serverInfo` keys, so the
  fields ride both levels — asserted on the wire by the AC6 spawn test.
- AC2: success results are `{structuredContent, content:[{type:"text",
  text:<compact JSON>}]}` with `text === JSON.stringify(structuredContent)`.
  Domain errors are `ErrorObject{code,message,retryable,tier?}` as
  compact JSON text with `isError:true` and **no** `structuredContent`:
  the SDK client validates `structuredContent` against the registered
  success `outputSchema` even on error results, and a union output
  schema breaks the SDK's server-side output validator (verified
  experimentally — `Cannot read properties of undefined (reading
  '_zod')`). Test: 4 calls, 2 errors (`UNKNOWN_TOPIC`,
  `JOB_NOT_FOUND`), every payload schema-parsed.
- AC3: corpus case `c05-proof-inc` (edited source per `edit.json`,
  real r38 `compiler.txt` through `parseDiagnostics` +
  `mapAdapterDiagnostic` in a test-double runner): diagnostic is
  `RATTLE-PROOF-OBLIGATION`, `file=main.skott`, `line=1` per
  `expected.json`, `origin:"skott"`, `raw` non-empty compiler text.
- AC4: `wait:false` returns `{jobId, progress}`; `skott_get_job` reads
  the seeded job back (`succeeded`, `exit 0`); `skott_pending_proofs`
  returns `{items:[], counts:{}, state:"empty"}` for a proved job with
  no markers; a `../` path is denied before the runner runs with
  `ErrorObject.code = "POLICY_DENIED"`, `tier:"code-execution"`
  (exit-4 semantics via policy-sandbox `validate()`).
- AC6: spawn test (`node test/fixtures/mcp-stdio-double.ts`) asserts
  stdout's first byte is `{`, every stdout line parses as a JSON-RPC
  frame, and a deliberate `console.log` in the check runner reaches
  stderr only (`redirectConsoleToStderr`). A second spawn test in
  `packages/cli/test/mcp-spawn.test.ts` drives the built
  `skott mcp` dist binary the same way.

## AC5 — pins, audit, abandoned-package check

Run 2026-12-21 in this worktree (pnpm workspace, `pnpm-workspace.yaml`
overrides: `zod 4.6.7`, `@modelcontextprotocol/sdk 1.32.3`):

```
$ pnpm why zod
zod@4.6.7
├─┬ @modelcontextprotocol/sdk@1.32.3
│ └── @skott-lang/mcp@0.1.0 (dependencies)
├── @skott-lang/protocol@0.1.0 (dependencies)
...
Found 1 version of zod

$ pnpm why @modelcontextprotocol/sdk
@modelcontextprotocol/sdk@1.32.3
└── @skott-lang/mcp@0.1.0 (dependencies)
Found 1 version of @modelcontextprotocol/sdk

$ pnpm audit --audit-level=high
3 vulnerabilities found
Severity: 3 moderate        # none at or above high

$ npm audit --audit-level=high        # in this repo: ENOLOCK (no package-lock.json; pnpm workspace)
npm error code ENOLOCK
npm error audit This command requires an existing lockfile.
```

`npm audit` needs a lockfile the pnpm workspace does not produce, so
it was run against an isolated lockfile holding exactly the two pins
(`/tmp/skott-mcp-audit`, `npm install --package-lock-only`):

```
$ npm audit --audit-level=high
found 0 vulnerabilities
```

Abandoned-package check: `npm view <pkg> deprecated` over every direct
dependency of `@modelcontextprotocol/sdk@1.32.3` (`@hono/node-server`,
`ajv`, `ajv-formats`, `content-type`, `cors`, `cross-spawn`,
`eventsource`, `eventsource-parser`, `express`, `express-rate-limit`,
`hono`, `jose`, `json-schema-typed`, `pkce-challenge`, `raw-body`,
`zod`, `zod-to-json-schema`) plus `zod` itself — **no deprecations**.
One zod (`4.6.7`) workspace-wide via override; exact SDK `1.32.3`.

## Live run on r38 (2026-12-21, as `skott`, `nice -n 15`, never root)

Staged copy at `/data/skott-run/e03s07/work` (rsync of this worktree
minus `.git`/`site`/`.internal`/`node_modules`/`dist`), wrapper twin at
`/data/skott-run/e03s07/work/bin/skott` (same env logic as
`$HOME/bin/skott`, execs the staged dist; `SKOTT_COMPILER_TREE`=
`/data/skott-run/e02s07/tree/rattle`). `pnpm install --frozen-lockfile`
+ `pnpm build` clean (a clean-tree parallel-build race on stale
`tsbuildinfo` was cleared by deleting `*.tsbuildinfo`; second build
green). Project at `/data/skott-run/e03s07/proj` (`skott.toml` pin +
`main.skott` = corpus `c05_specs_inc` with the `c05-proof-inc` edit).
A node client spawned `skott mcp`, sent initialize / tools/list /
`skott_check {paths:["main.skott"], mode:"proved"}`; exit 0 in 19 s:

```
INIT {"skottVersion": "0.1.0", "schemaVersion": 1, "compilerRev": "3237c1496bb7566637d2bacf51c67d8c984d4e56", "edition": "0.1", "capabilities": {"tools": {"listChanged": true}}}
TOOLS ['skott_check', 'skott_build', 'skott_get_job', 'skott_lookup_lemma', 'skott_lookup_contract', 'skott_pending_proofs', 'skott_audit_proof', 'skott_explain_syntax']
CALL isError None accepted False exit 1 ndiag 1
 DIAG RATTLE-UNCLASSIFIED main.skott {'startLine': 3, 'startCol': 3, 'endLine': 3, 'endCol': 37} origin skott raw[:80] Starting local Bazel server (9.3.1) and connecting to it... | Computing main repo
firstByte={ frames=3 stderrBytes=0
```

Findings, honestly: (1) the live diagnostic maps correctly to
`.skott` coordinates (`main.skott:3`, `.rt` span/snippet preserved
under `rt`) but classifies as `RATTLE-UNCLASSIFIED` with the whole
Bazel output as `raw` — the corpus-capture path classifies the same
defect as `RATTLE-PROOF-OBLIGATION`; classification of live Bazel
output is E03-S09 hardening territory, not this story. (2) stdout
held exactly 3 protocol frames, first byte `{`, stderr empty, and
`.skott/audit.log` gained the check's decision records. No stray
`skott mcp` process remained.

## Notes / deviations

- `skott mcp --remote` exits 3 with an E03-S08 pointer (remote proxy
  is S08); `--unsafe-no-sandbox` exits 4 audited (scope unchanged).
- Detached (`wait:false`) jobs re-dispatch `skott check/build --local`
  inside the job host, mirroring `buildInnerRunSpec`; their
  `result.diagnostics` stay `[]` (the E03-S04 job host records
  progress lines, not parsed diagnostics) — poll `skott_get_job`.
- `skott_lookup_lemma` without `SKOTT_COMPILER_TREE` (or with an
  unbuildable tree) returns `LEMMA_INDEX_UNAVAILABLE` instead of an
  empty result (fail closed).
