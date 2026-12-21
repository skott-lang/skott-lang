# M1 SEA gate — single-file bundle and Node SEA proof (E02-S10)

Date: 2026-12-21. Verdict: **PASS** (AC1–AC4, evidence below).

## AC1 — `pnpm --filter cli bundle` emits ESM + CJS, no `.ts` in the tarball

`packages/cli/scripts/bundle.mjs` (esbuild, exact-pinned `esbuild@0.28.2`
in `packages/cli` devDependencies) bundles the light entry
`packages/cli/src/bin.ts` (workspace packages aliased to `src/`, so no
stale `dist/` is needed) into:

- `packages/cli/dist/skott.js` — ESM, 1.2 MB, the npm artefact
  (`bin: { "skott": "./dist/skott.js" }`, shebang preserved);
- `packages/cli/dist/skott.cjs` — CJS, 1,242,904 bytes, no top-level
  await (the SEA input).

Both outputs smoke green: `node dist/skott.js version --json` and
`node dist/skott.cjs version --json` print
`{"version":"0.1.0","schemaVersion":1}`.

`npm pack --dry-run` in `packages/cli` lists exactly two files
(`package.json`, `dist/skott.js`) — no `.ts` source (the `files` field
ships only the bundle). Covered by `packages/cli/test/bundle.test.ts`
and the CI `pack` job.

## AC2 — SEA for linux-x64 and darwin-arm64, `version --json` runs on both

Builder: `packages/cli/scripts/build-sea.mjs`
(`node --experimental-sea-config` → postject injection → smoke).
`postject@1.0.0-alpha.6` is exact-pinned in `packages/cli`
devDependencies (and at the root). Sentinel fuse:
`NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`.

Both targets are built with the ONE `.nvmrc` pin, Node v22.23.4
(`build-sea.mjs` refuses any other resolved `node --version`):

- **linux-x64** — built on r38 (Ubuntu 22.04.5, glibc 2.35, as the
  unprivileged `skott` user under `nice -n 15`, work dir
  `/data/skott-run/e02s10/work2/`). The official
  `node-v22.23.4-linux-x64.tar.xz` was fetched there (sha256
  `1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce`
  verified against `SHASUMS256.txt`) and passed with `--node`; r38's
  system Node v22.23.1 was neither used nor changed. Injection:
  `postject <bin> NODE_SEA sea.blob --sentinel-fuse NODE_SEA_FUSE_…`.
  Result (126,225,600 bytes): `skott version --json` →
  `{"version":"0.1.0","schemaVersion":1}`, exit 0.
- **darwin-arm64** — built locally on this Mac (macOS 26.7, arm64)
  with the same pinned Node v22.23.4 darwin-arm64 binary fetched
  into `/tmp/skott-node-22.23.4-darwin-arm64/` (tarball sha256
  `037650d0839f457747396f052073fb48333d31bf5abd3c98b74da20d89ebb1ad`
  verified against `SHASUMS256.txt`; system Node 26 untouched).
  Injection: signature removed,
  `postject <bin> NODE_SEA_BLOB sea.blob --macho-segment-name
NODE_SEA --sentinel-fuse NODE_SEA_FUSE_…`, then `codesign --sign -`.
  Result (113,359,280 bytes): `skott version --json` →
  `{"version":"0.1.0","schemaVersion":1}`, exit 0, and
  `codesign -v` exits 0 (ad-hoc signature valid).

Two postject/Node-22.23 quirks were found empirically and are encoded
in `build-sea.mjs`: (1) alpha.6 looks for the legacy
`POSTJECT_SENTINEL_…` string unless `--sentinel-fuse` is passed, while
Node binaries carry `NODE_SEA_FUSE_…`; (2) Node 22.23's runtime looks
up Mach-O section `__NODE_SEA_BLOB`, and postject names the section
`__<resource-name>` — so the darwin resource must be named
`NODE_SEA_BLOB` (with `NODE_SEA` the injected binary segfaults in
`BlobDeserializer::ReadArithmetic`; verified with a minimal SEA).

CI definition: `.github/workflows/sea.yml` (manual `workflow_dispatch`
or `v*` tag push; matrix `ubuntu-22.04` → linux-x64, `macos-latest` →
darwin-arm64; pinned Node via `.nvmrc`; bundle → SEA build → version
smoke → `codesign -v` on macOS). Artefacts are CI-smoke only and are
not uploaded to a GitHub Release.

Note on the pin: ONE version for both targets — the `.nvmrc` pin
(22.23.4 since f4ef51a). `build-sea.mjs` ENFORCES it (cap E02-S10):
it refuses any resolved `node --version` other than the `.nvmrc`
pin before writing anything, so each host fetches the pinned
binary into a temp/work dir (sha256-verified, system Node untouched)
and passes it with `--node`. The first proof (22.23.1 linux /
22.23.3 darwin) predates the enforcement and is superseded by the
22.23.4 rebuild above. CI cannot drift either: `sea.yml` installs
Node via `node-version-file: .nvmrc` and builds with no `--node`
override, so the builder's own pin check guards the job.

## AC3 — cold start under 300 ms; no typescript in the metafile

`skott version` median over 10 runs (subprocess wall time):

| host                               | artefact                                   | median  |
| ---------------------------------- | ------------------------------------------ | ------- |
| this Mac (darwin-arm64)            | SEA binary (Node v22.23.4)                 | 45 ms   |
| this Mac                           | `dist/skott.js` (ESM, via system Node 26)  | 67 ms   |
| this Mac                           | `dist/skott.cjs` (CJS, via system Node 26) | 51 ms   |
| r38 (Ubuntu 22.04.5, `nice -n 15`) | SEA binary (Node v22.23.4)                 | 83.5 ms |

All medians are well under 300 ms. The `version` fast path lives in
`src/bin.ts`, which statically imports only `./argv.ts`,
`./exit-codes.ts` and `./version.ts`; the heavy entry (`index.ts` →
transpiler, protocol/zod schemas, compiler-adapter, policy-sandbox)
is lazy-imported only for other commands (asserted in
`bundle.test.ts`).

Metafile assertion: `bundle.mjs` fails the build if any esbuild
metafile input path contains `node_modules/typescript`; both
metafiles (`dist/skott.js.meta.json`, `dist/skott.cjs.meta.json`)
were checked — no typescript input.

## AC4 — npm install is the documented fallback

If the SEA binary fails on a host (old glibc, unsupported arch, …),
the supported fallback is the npm artefact — the same single ESM
file, run by any Node ≥ 22.18:

```bash
pnpm --filter @skott-lang/cli bundle   # emits packages/cli/dist/skott.js
(cd packages/cli && npm pack)          # writes packages/cli/skott-lang-cli-0.1.0.tgz
npm install -g packages/cli/skott-lang-cli-0.1.0.tgz
skott version --json
```

Notes: `npm pack --prefix packages/cli` does NOT pack `packages/cli`
(`--prefix` sets the cwd prefix npm reads config from; it then packs
the current directory's package — verified: from the repo root it
packs `skott-lang` whole-repo, from elsewhere it ENOENTs). Pack from
inside `packages/cli` instead (dry-run verified: lists exactly
`package.json` + `dist/skott.js`). Once published (E06) the same
fallback is `npm install -g @skott-lang/cli`.

Publishing to npm is out of scope here (E06 release story); until
then the tarball from `npm pack` is the installable artefact.

## E02-S08 LOW fix carried by this story

On a transpile/parse error, `skott check --json`'s final object now
carries `meaning: "transpile failed"` (exit stays 1, compiler never
invoked) instead of `"proof failed"`; compiler proof failures keep
`"proof failed"`. Covered by tests for one classified SKOTT-T001
rejection and one thrown-ParseError (SKOTT-T999) case in
`packages/cli/test/skott-cli.test.ts`, plus a meaning assertion on
the existing proof-failure JSON test.

## Known limits (recorded, not hidden)

- The single-file bundle/SEA does not ship the detached-jobs host
  script (`policy-sandbox` jobs): `startJob` now fails closed with a
  named error instead of crashing on the empty CJS `import.meta`.
  Detached jobs remain a workspace-dist feature.
- The npm tarball ships only `dist/skott.js` (per AC1); the
  programmatic `exports` (`./dist/index.js`) resolve in the
  workspace after `pnpm build`, not from the tarball. Publishing
  (E06) reconciles this.
