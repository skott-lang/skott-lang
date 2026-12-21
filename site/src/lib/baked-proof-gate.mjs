// Baked-proof stamp gate (E06-S03 AC3/AC4/AC6/AC9).
//
// Production builds fail before any page renders when a sample's
// BakedProof is missing, invalid, stale (stamp fields vs skott.toml /
// workspace version), source-changed, or when a proofs/ file is an
// orphan. Dev renders without ticks: problems are warnings only.
//
// `skott.toml` is read through the E02 parser (`parseSkottToml` from
// @skott-lang/protocol) — no second TOML parser, and this lib imports
// no compiler package (AC9).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  BakedProofSchema,
  normaliseSampleText,
  parseBakeFences,
  parseSkottToml,
} from "@skott-lang/protocol";

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function walkFiles(dir, depth, out) {
  if (depth > 6) throw new Error(`baked-proof-gate: scan exceeded max depth 6 at ${dir}`);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(`baked-proof-gate: refusing symlinked entry ${abs}`);
    if (entry.isDirectory()) walkFiles(abs, depth + 1, out);
    else if (entry.isFile()) out.push(abs);
  }
}

/** Every bake sample: `site/src/data/samples/*.skott` (id = file stem) plus `skott bake=<id>` fences under `site/src/content/**`. */
export function enumerateSiteSamples(root) {
  const samples = [];
  const samplesDir = join(root, "site/src/data/samples");
  if (existsSync(samplesDir)) {
    for (const name of readdirSync(samplesDir).sort()) {
      if (!name.endsWith(".skott")) continue;
      const abs = join(samplesDir, name);
      if (!statSync(abs).isFile()) continue;
      samples.push({
        id: name.slice(0, -".skott".length),
        text: readFileSync(abs, "utf8"),
        origin: `site/src/data/samples/${name}`,
      });
    }
  }
  const contentDir = join(root, "site/src/content");
  if (existsSync(contentDir)) {
    const files = [];
    walkFiles(contentDir, 0, files);
    files.sort();
    for (const abs of files) {
      if (!abs.endsWith(".md")) continue;
      const rel = relative(root, abs).split("\\").join("/");
      for (const fence of parseBakeFences(readFileSync(abs, "utf8"))) {
        samples.push({ id: fence.id, text: fence.text, origin: `${rel}#bake=${fence.id}` });
      }
    }
  }
  return samples;
}

function formatProblem(p) {
  const head = `[baked-proof-gate] sample "${p.sample}": ${p.reason}`;
  return p.detail ? `${head} (${p.detail})` : head;
}

/**
 * Validate committed proofs against the samples and the current
 * stamp. Returns { ok, problems, warnings } where problems are
 * production failures; in dev mode ok is always true and problems
 * are downgraded to warnings (AC4: dev renders without ticks).
 */
export function validateBakedProofs(root, { mode = "production" } = {}) {
  const problems = [];
  const push = (sample, reason, detail) =>
    problems.push({ sample, reason, ...(detail ? { detail } : {}) });

  let toml;
  try {
    toml = parseSkottToml(readFileSync(join(root, "skott.toml"), "utf8"));
  } catch (error) {
    push(
      "(project)",
      "invalid",
      `skott.toml: ${error instanceof Error ? error.message.split("\n")[0] : "unreadable"}`,
    );
  }
  let skottVersion = null;
  try {
    skottVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version ?? null;
  } catch (error) {
    console.error("[baked-proof-gate] reading workspace package.json failed", error);
    push("(project)", "invalid", "package.json: cannot read workspace version");
  }
  const expectedStamp = {
    compilerRev: toml?.compiler?.rev,
    compilerSha256: toml?.compiler?.sha256,
    skottVersion,
    edition: toml?.language?.edition,
  };
  for (const [field, value] of Object.entries(expectedStamp)) {
    if (value === undefined || value === null)
      push(
        "(project)",
        "invalid",
        `skott.toml/package.json: missing expected stamp field ${field}`,
      );
  }

  let samples;
  try {
    samples = enumerateSiteSamples(root);
  } catch (error) {
    console.error("[baked-proof-gate] sample enumeration failed", error);
    push("(project)", "invalid", error instanceof Error ? error.message : "sample scan failed");
    samples = [];
  }
  const byId = new Map();
  for (const s of samples) {
    if (!ID_RE.test(s.id)) push(s.id, "invalid-id", s.origin);
    if (byId.has(s.id)) push(s.id, "duplicate", `${byId.get(s.id).origin} and ${s.origin}`);
    else byId.set(s.id, s);
  }

  const proofsDir = join(root, "proofs");
  const proofIds = new Set();
  if (existsSync(proofsDir)) {
    for (const name of readdirSync(proofsDir).sort()) {
      if (name.endsWith(".json")) proofIds.add(name.slice(0, -".json".length));
    }
  }

  for (const [id, sample] of byId) {
    if (!ID_RE.test(id)) continue; // already reported invalid-id
    const proofPath = join(proofsDir, `${id}.json`);
    if (!proofIds.has(id)) {
      push(id, "missing", sample.origin);
      continue;
    }
    let proof;
    try {
      const parsed = BakedProofSchema.safeParse(JSON.parse(readFileSync(proofPath, "utf8")));
      if (!parsed.success) {
        push(
          id,
          "invalid",
          parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")
            .slice(0, 300),
        );
        continue;
      }
      proof = parsed.data;
    } catch (error) {
      console.error(`[baked-proof-gate] reading proof ${id} failed`, error);
      push(id, "invalid", "unparseable JSON");
      continue;
    }
    if (proof.id !== id) push(id, "invalid", `field id: proof id "${proof.id}" != filename`);
    const expectedHash = createHash("sha256")
      .update(normaliseSampleText(sample.text), "utf8")
      .digest("hex");
    if (proof.sourceSha256 !== expectedHash) push(id, "source-changed", sample.origin);
    const stampFields = [
      ["compilerRev", expectedStamp.compilerRev],
      ["compilerSha256", expectedStamp.compilerSha256],
      ["skottVersion", expectedStamp.skottVersion],
      ["edition", expectedStamp.edition],
    ];
    for (const [field, expected] of stampFields) {
      if (expected != null && proof.stamp[field] !== expected)
        push(
          id,
          "stale-stamp",
          `field ${field}: proof ${JSON.stringify(proof.stamp[field])} != current ${JSON.stringify(expected)}`,
        );
    }
    const rtRel = proof.generatedPath;
    if (rtRel !== `proofs/${id}.rt`)
      push(id, 'invalid', `field generatedPath: ${JSON.stringify(rtRel)} != "proofs/${id}.rt"`);
    const rtAbs = join(root, rtRel);
    if (!existsSync(rtAbs)) {
      push(id, "missing", `generatedPath ${rtRel}`);
    } else {
      const rtHash = createHash("sha256").update(readFileSync(rtAbs, "utf8"), "utf8").digest("hex");
      if (rtHash !== proof.generatedSha256)
        push(id, "invalid", `field generatedSha256: ${rtRel} content changed`);
    }
  }
  for (const id of proofIds) {
    if (!byId.has(id)) push(id, "orphan", `proofs/${id}.json has no sample`);
  }

  if (mode === "dev") return { ok: true, problems: [], warnings: problems };
  return { ok: problems.length === 0, problems, warnings: [] };
}

/** Astro hook body: production throws naming every problem; dev only warns. */
export function runStampGate(root, { dev = false, log = console } = {}) {
  const result = validateBakedProofs(root, { mode: dev ? "dev" : "production" });
  for (const w of result.warnings) log.warn?.(`${formatProblem(w)} (dev: rendering without ticks)`);
  if (!result.ok) {
    const lines = result.problems.map(formatProblem);
    throw new Error(`baked-proof stamp gate failed:\n${lines.join("\n")}`);
  }
  return result;
}

export { formatProblem };
