# M0 pins (mirror of packaging/pins.json)

Canonical record: `packaging/pins.json`. This file mirrors it for gate readers.

- packageManager: `pnpm@11.5.3`; Node `>=22.18` (`.nvmrc` 22.23.3)
- Root devDependencies (exact): `@types/node` 22.18.6, `esbuild` 0.28.2,
  `postject` 1.0.0-alpha.6, `typescript` 5.9.3
- pnpm overrides: `zod` 4.6.7, `@modelcontextprotocol/sdk` 1.32.3;
  carve-out `astro>zod` / `zod-to-ts>zod` 3.25.76 (architecture L1: Astro 5
  keeps its nested zod 3; all protocol/tooling packages use the one zod 4.6.7)
- Audit (2026-12-20, `pnpm audit --json` filtered to the AC6 packages; npm
  audit needs a package-lock.json this pnpm workspace does not have): no
  advisories for zod 4.6.7, @modelcontextprotocol/sdk 1.32.3, esbuild 0.28.2
  (pinned), or postject 1.0.0-alpha.6; none deprecated. The single esbuild
  advisory found (low, GHSA-g7r4-m6w7-qqqr) affects only the site-nested
  esbuild 0.27.7 on the Astro branch.
- MCP/zod smoke: `packages/mcp/test/smoke.test.ts` registers, lists and calls
  a dummy tool whose input is a zod 4.6.7 schema on the pinned SDK; exit 0.
  Compatible — the zod 3.25 + zod-to-json-schema fallback was not applied.
