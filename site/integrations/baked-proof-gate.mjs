// Baked-proof stamp gate as an Astro integration (E06-S03 AC9):
// `astro:build:start` runs before any page renders and fails the
// production build on missing/invalid/stale/source-changed/orphan
// proofs. In dev it never runs (dev renders without ticks, AC4).
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runStampGate } from "../src/lib/baked-proof-gate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");

export default function bakedProofGate() {
  return {
    name: "skott-baked-proof-gate",
    hooks: {
      "astro:build:start": () => {
        runStampGate(repoRoot, { dev: false });
      },
    },
  };
}
