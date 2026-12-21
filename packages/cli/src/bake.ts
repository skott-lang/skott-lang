/**
 * `skott bake` (E06-S03): transpile every site sample, run the proved
 * check in the sandbox, audit the proof, and write the stamped
 * `proofs/<id>.json` + generated `proofs/<id>.rt`. A contract tick is
 * green only when the proved check exits 0, the audit is clean for
 * that line, no diagnostic maps onto it, and its generated span is
 * present in the `.rt` (AC8). Reruns skip samples whose source hash
 * and stamp fields are unchanged (AC2); the date/hostKernel stamp
 * fields never force a rebake on their own.
 *
 * Failure posture: every per-sample failure still writes a proof
 * (failure stored, zero green ticks, AC5) and the command exits 1;
 * environment/policy failures (no compiler tree, unsafe flag, bad
 * pin/edition, unenumerable samples) exit 3/4/2 before any proof is
 * written. Diagnostics are relativised before they are stored: no
 * absolute host paths, user names or RFC1918 addresses (AC7).
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import { auditProof } from "@skott-lang/mcp";
import {
  BakedProofSchema,
  normaliseSampleText,
  parseBakeFences,
  parseSkottToml,
  SCHEMA_VERSION,
  spanText,
  type AuditFinding,
  type BakedProof,
  type BakedProofTick,
  type ContractLink,
  type Diagnostic,
  type Span,
} from "@skott-lang/protocol";
import type { CheckOptions, CheckResult } from "@skott-lang/compiler-adapter";
import { coreCheck } from "./core.ts";
import { release as osRelease } from "node:os";
import { auditRefusalRecord, defaultGateSeams, type GateSeams } from "@skott-lang/policy-sandbox";
import {
  readCompilerPin,
  readEdition,
  readRemoteConfig,
  readRemoteCpuset,
  SUPPORTED_EDITION,
} from "./pin.ts";
import {
  pullRemoteProofs,
  newSessionId,
  runRemoteSession,
  type RemoteTransportSeams,
} from "./remote.ts";
import { mapAdapterDiagnostic, prepareSources, type PreparedSources } from "./transpile.ts";
import { UsageError } from "./argv.ts";
import { EXIT_CODES } from "./exit-codes.ts";
import { SKOTT_VERSION } from "./version.ts";

export interface BakeSample {
  id: string;
  /** Display origin stored in the proof (`source`). */
  sourceLabel: string;
  /** Raw sample text as baked (normalised only for hashing). */
  text: string;
  /** Project-relative `.skott` path when the sample lives on disk. */
  diskRel?: string;
  aux: readonly { path: string; content: string }[];
}

export type BakeCheckFn = (
  sources: readonly SourceInput[],
  opts: { mode: "proved" },
) => Promise<CheckResult>;

export interface BakeDeps {
  checkFn?: BakeCheckFn;
  now?: () => Date;
  kernel?: string;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  sandboxSeams?: Parameters<typeof coreCheck>[0]["seams"];
  compilerOpts?: Omit<CheckOptions, "actor" | "seams"> & { actor: "cli" };
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const MAX_SAMPLE_BYTES = 10 * 1024 * 1024;
const AUX_DIRS = ["proofs", "specs"] as const;

export function assertBakeId(id: string, where: string): void {
  if (!ID_RE.test(id))
    throw new UsageError(
      `bake sample id ${JSON.stringify(id)} at ${where} is not kebab-case ([a-z0-9-]); refusing to bake it`,
    );
}

function readTextFile(abs: string, what: string): string {
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch (error) {
    console.error(`[cli.bake] reading ${what} failed`, error);
    throw new UsageError(`cannot read ${what}`);
  }
  if (text.length > MAX_SAMPLE_BYTES)
    throw new UsageError(`${what} exceeds ${MAX_SAMPLE_BYTES} bytes`);
  return text;
}

/** Aux `proofs/`+`specs/` files beside a disk sample (same fail-closed rules as the check path's readAuxFiles in index.ts). */
function readSampleAux(root: string, diskRel: string): { path: string; content: string }[] {
  const sourceAbs = resolve(root, diskRel);
  const sourceDir = dirname(sourceAbs);
  const aux: { path: string; content: string }[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 4)
      throw new UsageError(
        `aux directory ${dir} for sample ${diskRel} exceeds max scan depth 4; refusing to silently drop deeper aux files under it`,
      );
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      console.error(`[cli.bake] reading aux dir ${dir} failed`, error);
      throw new UsageError(`cannot read aux directory ${dir} for sample ${diskRel}`);
    }
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isSymbolicLink())
        throw new UsageError(`refusing to follow symlinked aux entry ${abs} for sample ${diskRel}`);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (!e.isFile())
        throw new UsageError(
          `aux entry ${abs} for sample ${diskRel} is neither file nor directory; refusing to silently drop it`,
        );
      else {
        const content = readTextFile(abs, `aux file ${abs} for sample ${diskRel}`);
        aux.push({ path: relative(sourceDir, abs).split(sep).join("/"), content });
      }
    }
  };
  for (const name of AUX_DIRS) {
    const dir = join(sourceDir, name);
    let st;
    try {
      st = lstatSync(dir);
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") continue;
      console.error(`[cli.bake] stating aux dir ${dir} failed`, error);
      throw new UsageError(`cannot read aux directory ${dir} for sample ${diskRel}`);
    }
    if (st.isSymbolicLink())
      throw new UsageError(
        `refusing to follow symlinked aux directory ${dir} for sample ${diskRel}`,
      );
    if (!st.isDirectory())
      throw new UsageError(`aux path ${dir} for sample ${diskRel} is not a directory`);
    walk(dir, 0);
  }
  aux.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return aux;
}

function assertInsideRoot(root: string, rel: string, what: string): string {
  const abs = resolve(root, rel);
  const r = relative(root, abs);
  if (r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r))
    throw new UsageError(`${what} ${rel} is outside the project root ${root}`);
  return abs;
}

/**
 * Enumerate bake samples: explicit `.skott` paths when given, else
 * `site/src/data/samples/*.skott` plus every `skott bake=<id>` fence
 * under `site/src/content/**`. Duplicate ids (file vs fence, or two
 * fences) are a usage error naming the id — never a silent overwrite.
 */
export function enumerateBakeSamples(root: string, explicitPaths: readonly string[]): BakeSample[] {
  const samples: BakeSample[] = [];
  const seen = new Map<string, string>();
  const add = (s: BakeSample, where: string): void => {
    assertBakeId(s.id, where);
    const prev = seen.get(s.id);
    if (prev !== undefined)
      throw new UsageError(
        `duplicate bake sample id ${JSON.stringify(s.id)} at ${where} (already defined by ${prev}); refusing to bake an ambiguous set`,
      );
    seen.set(s.id, where);
    samples.push(s);
  };
  if (explicitPaths.length > 0) {
    for (const p of explicitPaths) {
      if (!p.endsWith(".skott")) throw new UsageError(`bake path ${p} is not a .skott sample`);
      const abs = assertInsideRoot(root, p, "bake path");
      const rel = p.split(sep).join("/");
      const id = basename(rel).slice(0, -".skott".length);
      add(
        {
          id,
          sourceLabel: rel,
          text: readTextFile(abs, `bake sample ${p}`),
          diskRel: rel,
          aux: readSampleAux(root, rel),
        },
        p,
      );
    }
    return samples;
  }
  const samplesDir = join(root, "site", "src", "data", "samples");
  if (existsSync(samplesDir)) {
    let entries: Dirent[];
    try {
      entries = readdirSync(samplesDir, { withFileTypes: true });
    } catch (error) {
      console.error(`[cli.bake] scanning samples dir failed`, error);
      throw new UsageError(`cannot scan samples directory ${samplesDir}`);
    }
    for (const e of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink())
        throw new UsageError(
          `refusing to follow symlinked sample entry ${join(samplesDir, e.name)}`,
        );
      if (!e.isFile() || !e.name.endsWith(".skott")) continue;
      const rel = `site/src/data/samples/${e.name}`;
      add(
        {
          id: e.name.slice(0, -".skott".length),
          sourceLabel: rel,
          text: readTextFile(join(samplesDir, e.name), `bake sample ${rel}`),
          diskRel: rel,
          aux: readSampleAux(root, rel),
        },
        rel,
      );
    }
  }
  // Shared aux for fence samples: the disk samples' proofs/+specs/
  // dirs under site/src/data/samples (read with the same fail-closed
  // rules; paths stay crate-relative `proofs/<name>`).
  const fenceAux: { path: string; content: string }[] = [];
  for (const auxName of AUX_DIRS) {
    const auxDir = join(samplesDir, auxName);
    if (!existsSync(auxDir)) continue;
    const st = lstatSync(auxDir);
    if (st.isSymbolicLink() || !st.isDirectory())
      throw new UsageError(`aux path ${auxDir} for fence samples is not a plain directory`);
    for (const e of readdirSync(auxDir, { withFileTypes: true })) {
      const abs = join(auxDir, e.name);
      if (e.isSymbolicLink() || !e.isFile())
        throw new UsageError(
          `aux entry ${abs} for fence samples is not a plain file; refusing to follow it`,
        );
      fenceAux.push({
        path: `${auxName}/${e.name}`,
        content: readTextFile(abs, `aux file ${abs} for fence samples`),
      });
    }
  }
  fenceAux.sort((a, b) => (a.path < b.path ? -1 : 1));
  const contentDir = join(root, "site", "src", "content");
  if (existsSync(contentDir)) {
    const mdFiles: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6)
        throw new UsageError(
          `content scan exceeded max depth 6 at ${dir}; refusing to skip the unscanned subtree`,
        );
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        console.error(`[cli.bake] scanning content dir ${dir} failed`, error);
        throw new UsageError(`cannot scan content directory ${dir}`);
      }
      for (const e of entries) {
        const abs = join(dir, e.name);
        if (e.isSymbolicLink())
          throw new UsageError(`refusing to follow symlinked content entry ${abs}`);
        if (e.isDirectory()) walk(abs, depth + 1);
        else if (e.isFile() && e.name.endsWith(".md")) mdFiles.push(abs);
      }
    };
    walk(contentDir, 0);
    mdFiles.sort();
    for (const abs of mdFiles) {
      const rel = relative(root, abs).split(sep).join("/");
      for (const fence of parseBakeFences(readTextFile(abs, `content file ${rel}`))) {
        add(
          {
            id: fence.id,
            sourceLabel: `${rel}#bake=${fence.id}`,
            text: fence.text,
            // Fence samples carry the shared site aux
            // (`site/src/data/samples/proofs/*.antt`): a fenced
            // programme proves through the same auto-tactic file as
            // the disk samples beside it (E06-S03 live fix: without
            // it the fence check fails while the identical disk
            // sample proves).
            aux: fenceAux,
          },
          `${rel} (bake=${fence.id})`,
        );
      }
    }
  }
  samples.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return samples;
}

/**
 * Relativise stored diagnostic/audit text (AC7): strip absolute host
 * paths (project root, /data/skott trees, home dirs, ULID session
 * dirs), user names and RFC1918 addresses.
 */
export function relativiseText(text: string, root: string): string {
  let out = text;
  const rootAbs = resolve(root);
  if (rootAbs.length > 1) out = out.split(`${rootAbs}/`).join("");
  out = out.replace(/[^\s"']*?\/data\/skott(?:-run)?\/[^\s"':]*/g, "");
  out = out.replace(/\/[0-9A-Z]{26}\//g, "/");
  out = out.replace(/\/(?:home|Users)\/[^/\s"':]+\//g, "/");
  out = out.replace(
    /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
    "host",
  );
  out = out.replace(/[A-Za-z0-9._-]+@host\b/g, "host");
  out = out.replace(/\/data\/skott/g, "");
  return out;
}

function relativisePath(file: string, root: string): string {
  const rel = relativiseText(file, root).replace(/^\/+/, "");
  if (rel !== "") return rel;
  const base = file.split("/").pop() ?? "";
  return base !== "" ? base : "unknown";
}

function relativiseDiagnostic(d: Diagnostic, root: string): Diagnostic {
  return {
    ...d,
    message: relativiseText(d.message, root),
    file: relativisePath(d.file, root),
    raw: relativiseText(d.raw, root),
    ...(d.hint !== undefined ? { hint: relativiseText(d.hint, root) } : {}),
    ...(d.rt !== undefined
      ? {
          rt: {
            ...d.rt,
            file: relativisePath(d.rt.file, root),
            snippet: relativiseText(d.rt.snippet, root),
          },
        }
      : {}),
    ...(d.goal !== undefined
      ? {
          goal: {
            text: relativiseText(d.goal.text, root),
            ...(d.goal.hypotheses !== undefined
              ? { hypotheses: d.goal.hypotheses.map((h) => relativiseText(h, root)) }
              : {}),
          },
        }
      : {}),
  };
}

function spansOverlap(a: Span, b: Span): boolean {
  if (a.startLine > b.endLine || b.startLine > a.endLine) return false;
  if (a.startLine === b.endLine || a.startLine === a.endLine) {
    // Same-line overlap by column (end-exclusive).
    return a.startCol < b.endCol && b.startCol < a.endCol;
  }
  return true;
}

/**
 * Tick semantics (AC8), pure: a contract line is green only if the
 * proved check exited 0, no diagnostic is mapped onto its span, no
 * audit finding overlaps it (an audit finding that overlaps no
 * contract taints the whole sample), and its generated span is
 * present (non-blank) in the `.rt`.
 */
export function computeTicks(args: {
  links: readonly ContractLink[];
  sourceText: string;
  rtText: string;
  checkExit: number;
  diagnostics: readonly Diagnostic[];
  auditFindings: readonly AuditFinding[];
}): BakedProofTick[] {
  const srcLines = args.sourceText.replace(/\r\n?/g, "\n").split("\n");
  const anyOverlap = (span: Span, spans: readonly Span[]): boolean =>
    spans.some((s) => spansOverlap(span, s));
  const strayFinding = args.auditFindings.some(
    (f) =>
      !anyOverlap(
        f.span,
        args.links.map((l) => l.srcSpan),
      ),
  );
  return args.links.map((link) => {
    let genPresent = false;
    try {
      genPresent = spanText(args.rtText, link.genSpan).trim().length > 0;
    } catch (error) {
      console.error(`[cli.bake] reading generated span for ${link.id} failed`, error);
      genPresent = false;
    }
    const mappedFail = args.diagnostics.some(
      (d) => d.origin === "skott" && spansOverlap(d.span, link.srcSpan),
    );
    const auditFail =
      strayFinding || args.auditFindings.some((f) => spansOverlap(f.span, link.srcSpan));
    const statement = (srcLines[link.srcSpan.startLine - 1] ?? "").trim();
    return {
      id: link.id,
      kind: link.kind,
      line: link.srcSpan.startLine,
      statement,
      status: args.checkExit === 0 && genPresent && !mappedFail && !auditFail ? "proved" : "failed",
    };
  });
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface BakeStampBase {
  compilerRev: string;
  compilerSha256: string;
  skottVersion: string;
  edition: string;
}

function stampMatches(proof: BakedProof, base: BakeStampBase): boolean {
  return (
    proof.stamp.compilerRev === base.compilerRev &&
    proof.stamp.compilerSha256 === base.compilerSha256 &&
    proof.stamp.skottVersion === base.skottVersion &&
    proof.stamp.edition === base.edition
  );
}

function readExistingProof(root: string, id: string): BakedProof | null {
  const file = join(root, "proofs", `${id}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = BakedProofSchema.safeParse(JSON.parse(readFileSync(file, "utf8")) as unknown);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    console.error(`[cli.bake] existing proof ${id} unreadable; treating as absent (rebake)`, error);
    return null;
  }
}

export interface BakeRunResult {
  exit: number;
  baked: number;
  skipped: number;
  failed: string[];
}

/**
 * Bake every enumerated sample (local execution; the remote dispatch
 * lives in `runBakeCli`). Writes `proofs/<id>.json` + `.rt` per
 * sample, prints per-sample lines plus the summary counts.
 */
export async function bakeSamples(args: {
  root: string;
  samples: readonly BakeSample[];
  stampBase: BakeStampBase;
  edition: string;
  deps?: BakeDeps;
}): Promise<BakeRunResult> {
  const deps = args.deps ?? {};
  const writeOut = deps.writeOut ?? ((t: string) => console.log(t));
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const now = deps.now ?? (() => new Date());
  const kernel = deps.kernel;
  const proofsDir = join(args.root, "proofs");
  let baked = 0;
  let skipped = 0;
  const failed: string[] = [];
  for (const sample of args.samples) {
    const normalised = normaliseSampleText(sample.text);
    const sourceSha256 = sha256Hex(normalised);
    const existing = readExistingProof(args.root, sample.id);
    if (
      existing !== null &&
      existing.sourceSha256 === sourceSha256 &&
      stampMatches(existing, args.stampBase) &&
      // Only a fully green proof is skippable: a stored failure
      // (check exit != 0, dirty audit, any failed tick) rebakes on
      // rerun so a transient host failure can be retried (AC2 covers
      // the unchanged-and-green case).
      existing.check.exit === 0 &&
      existing.audit.clean &&
      existing.ticks.every((t) => t.status === "proved") &&
      existsSync(join(args.root, "proofs", `${sample.id}.rt`)) &&
      sha256Hex(readFileSync(join(args.root, "proofs", `${sample.id}.rt`), "utf8")) ===
        existing.generatedSha256
    ) {
      skipped++;
      if (
        existing.check.exit !== 0 ||
        !existing.audit.clean ||
        existing.ticks.some((t) => t.status === "failed")
      )
        failed.push(sample.id);
      writeErr(`skipped ${sample.id} (unchanged)`);
      continue;
    }
    const displayPath = sample.diskRel ?? `${sample.id}.skott`;
    const prepared: PreparedSources = prepareSources(
      [
        {
          path: displayPath,
          content: sample.text,
          ...(sample.aux.length > 0 ? { aux: sample.aux } : {}),
        },
      ],
      { root: args.root, edition: args.edition },
    );
    let rtText = "";
    let links: ContractLink[] = [];
    let diagnostics: Diagnostic[] = prepared.diagnostics.map((d) =>
      relativiseDiagnostic(d, args.root),
    );
    let checkExit = 1;
    if (!prepared.failed) {
      const entry = [...prepared.maps.values()][0];
      rtText = entry?.rtText ?? "";
      links = entry?.map.contractLinks ?? [];
      try {
        const checkFn: BakeCheckFn =
          deps.checkFn ??
          (async (sources, opts) => {
            if (deps.compilerOpts === undefined)
              throw new Error("bake: no compiler options configured (SKOTT_COMPILER_TREE missing)");
            return coreCheck({
              actor: "cli",
              sources: [...sources],
              compiler: {
                ...deps.compilerOpts,
                ...(deps.sandboxSeams !== undefined ? { seams: deps.sandboxSeams } : {}),
              },
              mode: opts.mode,
            });
          });
        const result = await checkFn(prepared.compilerSources, { mode: "proved" });
        const row = result.rows[0];
        const proved = row?.proved ?? null;
        checkExit = proved?.exitCode ?? (result.accepted ? 0 : 1);
        const compilerPath = prepared.compilerSources[0]?.path ?? "";
        diagnostics = [
          ...prepared.diagnostics.map((d) => relativiseDiagnostic(d, args.root)),
          ...(proved?.diagnostics ?? []).map((d) =>
            relativiseDiagnostic(mapAdapterDiagnostic(d, prepared, compilerPath), args.root),
          ),
        ];
      } catch (error) {
        console.error(`[cli.bake ${sample.id}] proved check failed to run`, error);
        checkExit = 1;
        diagnostics = [
          ...diagnostics,
          relativiseDiagnostic(
            {
              schemaVersion: SCHEMA_VERSION,
              id: `BAKE-CHECK-${sample.id}`,
              severity: "error",
              phase: "env",
              code: "BAKE-CHECK-FAILED",
              message: "proved check could not run; see server log",
              file: sample.sourceLabel,
              span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
              origin: "skott",
              raw: "proved check could not run",
              compiler: { repo: "@skott-lang/cli", rev: "unpinned" },
            },
            args.root,
          ),
        ];
      }
    }
    // Audit (AC8): on-disk samples audit in place; fence samples are
    // staged under .skott/bake-audit/ and removed afterwards.
    let auditFindings: AuditFinding[] = [];
    let auditStageDir: string | null = null;
    try {
      let auditRel: string;
      if (sample.diskRel !== undefined) {
        auditRel = sample.diskRel;
      } else {
        auditStageDir = join(args.root, ".skott", "bake-audit");
        mkdirSync(auditStageDir, { recursive: true });
        writeFileSync(join(auditStageDir, `${sample.id}.skott`), normalised, "utf8");
        auditRel = `.skott/bake-audit/${sample.id}.skott`;
      }
      const out = auditProof({ paths: [auditRel] }, { projectRoot: args.root });
      auditFindings = out.findings.map((f) => ({
        ...f,
        file: sample.diskRel !== undefined ? relativiseText(f.file, args.root) : sample.sourceLabel,
      }));
    } catch (error) {
      console.error(`[cli.bake ${sample.id}] audit failed`, error);
      diagnostics = [
        ...diagnostics,
        {
          schemaVersion: SCHEMA_VERSION,
          id: `BAKE-AUDIT-${sample.id}`,
          severity: "error",
          phase: "policy",
          code: "BAKE-AUDIT-FAILED",
          message: "proof audit could not run; ticks withheld",
          file: sample.sourceLabel,
          span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
          origin: "skott",
          raw: "proof audit could not run",
          compiler: { repo: "@skott-lang/cli", rev: "unpinned" },
        },
      ];
      auditFindings = [
        {
          kind: "assume",
          file: sample.sourceLabel,
          span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
        },
      ];
    } finally {
      if (auditStageDir !== null) {
        try {
          rmSync(auditStageDir, { recursive: true, force: true });
        } catch (error) {
          console.error(`[cli.bake ${sample.id}] removing audit staging failed`, error);
        }
      }
    }
    const ticks = computeTicks({
      links,
      sourceText: sample.text,
      rtText,
      checkExit,
      diagnostics,
      auditFindings,
    });
    const proof: BakedProof = {
      schemaVersion: SCHEMA_VERSION,
      id: sample.id,
      source: sample.sourceLabel,
      sourceSha256,
      generatedSha256: sha256Hex(rtText),
      generatedPath: `proofs/${sample.id}.rt`,
      check: { mode: "proved", exit: checkExit },
      diagnostics,
      audit: { clean: auditFindings.length === 0, findings: auditFindings },
      ticks,
      stamp: {
        ...args.stampBase,
        date: now().toISOString().slice(0, 10),
        hostKernel: kernel ?? "unknown",
      },
    };
    const parsedProof = BakedProofSchema.safeParse(proof);
    if (!parsedProof.success) {
      console.error(
        `[cli.bake ${sample.id}] built proof failed schema validation`,
        parsedProof.error,
      );
      throw new UsageError(
        `bake produced an invalid proof for sample ${sample.id}; refusing to store it`,
      );
    }
    try {
      mkdirSync(proofsDir, { recursive: true });
      writeFileSync(join(proofsDir, `${sample.id}.rt`), rtText, "utf8");
      writeFileSync(
        join(proofsDir, `${sample.id}.json`),
        `${JSON.stringify(proof, null, 2)}\n`,
        "utf8",
      );
    } catch (error) {
      console.error(`[cli.bake ${sample.id}] writing proof failed`, error);
      throw new UsageError(`cannot write proof for sample ${sample.id}`);
    }
    baked++;
    if (checkExit !== 0 || !proof.audit.clean || ticks.some((t) => t.status === "failed"))
      failed.push(sample.id);
    const passed = ticks.filter((t) => t.status === "proved").length;
    writeOut(
      `baked ${sample.id}: ${passed}/${ticks.length} ticks proved (check exit ${checkExit})`,
    );
  }
  writeErr(`bake: ${baked} baked, ${skipped} skipped, ${failed.length} failed`);
  return {
    exit: failed.length > 0 ? EXIT_CODES.proofFailed : EXIT_CODES.ok,
    baked,
    skipped,
    failed,
  };
}

export interface BakeCliSeams {
  cwd?: string;
  env?: Record<string, string | undefined>;
  platform?: string;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  gate?: GateSeams;
  kernelRelease?: string;
  now?: () => Date;
  checkFn?: BakeCheckFn;
  sandboxRunner?: CheckOptions["runner"];
  remoteSession?: typeof runRemoteSession;
  pullProofs?: (
    host: string,
    remoteSessionDir: string,
    localProofsDir: string,
  ) => Promise<{ exitCode: number }>;
  transportSeams?: RemoteTransportSeams;
  remotePollMs?: number;
}

export interface BakeCliArgs {
  paths: readonly string[];
  remote: string | null;
  local: boolean;
  json: boolean;
  dryRun: boolean;
  unsafeNoSandbox: boolean;
}

/**
 * `skott bake` dispatch (E06-S03): `--unsafe-no-sandbox` is refused
 * audited (INTERIM-UNSAFE never covers bake); `--remote`/configured
 * host/macOS routes through the E03 remote session and pulls the
 * written `proofs/` back; otherwise the bake runs locally and needs
 * `SKOTT_COMPILER_TREE` (exit 3 without it).
 */
export async function runBakeCli(args: BakeCliArgs, seams: BakeCliSeams = {}): Promise<number> {
  const root = resolve(seams.cwd ?? process.cwd());
  const env = seams.env ?? process.env;
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const gate = seams.gate ?? defaultGateSeams();
  if (args.unsafeNoSandbox) {
    auditRefusalRecord(
      {
        command: "bake",
        argv: ["skott", "bake"],
        projectRoot: root,
        actor: "cli",
        unsafeNoSandbox: true,
      },
      gate,
    );
    writeErr("--unsafe-no-sandbox covers only check and build, never bake (INTERIM-UNSAFE scope)");
    return EXIT_CODES.policyRefused;
  }
  let cfg: ReturnType<typeof readRemoteConfig>;
  try {
    cfg = readRemoteConfig(root);
  } catch (error) {
    console.error("[cli.bake] [remote] config read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote] config");
    return EXIT_CODES.usage;
  }
  const platform = seams.platform ?? process.platform;
  const remoteHost = args.remote ?? cfg.host;
  const wantsRemote =
    args.remote !== null || (remoteHost !== null && !args.local) || platform === "darwin";
  if (wantsRemote) {
    if (remoteHost === null) {
      writeErr(
        "skott bake: no remote host configured — set [remote].host in skott.toml or pass --remote <user@host|alias> (exit 3)",
      );
      return EXIT_CODES.envMissing;
    }
    const sessionId = newSessionId();
    const sessionRunner = seams.remoteSession ?? runRemoteSession;
    const code = await sessionRunner({
      host: remoteHost,
      remoteDirBase: cfg.dir,
      cpuset: cfg.cpuset,
      projectRoot: root,
      command: "bake",
      args: [...args.paths],
      mode: "proved",
      dryRun: args.dryRun,
      localVersion: { version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION },
      sessionId,
      writeOut,
      writeErr,
      ...(seams.transportSeams !== undefined ? { seams: seams.transportSeams } : {}),
      ...(seams.remotePollMs !== undefined ? { pollMs: seams.remotePollMs } : {}),
    });
    if (args.dryRun) return code;
    if (code !== EXIT_CODES.ok && code !== EXIT_CODES.proofFailed) return code;
    const remoteSessionDir = `${cfg.dir.replace(/\/+$/, "")}/${sessionId}`;
    const pull =
      seams.pullProofs ??
      ((host: string, remoteDir: string, localDir: string) =>
        pullRemoteProofs({
          host,
          remoteSessionDir: remoteDir,
          localProofsDir: localDir,
          ...(seams.transportSeams !== undefined ? { seams: seams.transportSeams } : {}),
        }));
    try {
      mkdirSync(join(root, "proofs"), { recursive: true });
      const pulled = await pull(remoteHost, remoteSessionDir, root);
      if (pulled.exitCode !== 0) {
        console.error(`[cli.bake remote] proofs pull exit ${pulled.exitCode}`);
        writeErr(
          "skott bake: remote bake finished but pulling proofs/ back failed; refusing to report success (exit 3)",
        );
        return EXIT_CODES.envMissing;
      }
    } catch (error) {
      console.error("[cli.bake remote] proofs pull failed", error);
      writeErr(
        "skott bake: remote bake finished but pulling proofs/ back failed; refusing to report success (exit 3)",
      );
      return EXIT_CODES.envMissing;
    }
    return code;
  }
  let pin;
  try {
    pin = readCompilerPin(root);
  } catch (error) {
    console.error("[cli.bake] pin read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid compiler pin");
    return EXIT_CODES.usage;
  }
  const edition = readEdition(root);
  if (edition !== null && edition !== SUPPORTED_EDITION) {
    writeErr(
      `skott: [language].edition ${JSON.stringify(edition)} is not supported (supported: ${SUPPORTED_EDITION}); edit skott.toml or run skott migrate when a migrator exists`,
    );
    return EXIT_CODES.usage;
  }
  const compilerTree = env.SKOTT_COMPILER_TREE;
  if (compilerTree === undefined && seams.checkFn === undefined) {
    writeErr(
      "skott bake: no compiler tree configured (SKOTT_COMPILER_TREE) — run `skott doctor`, set up the compiler, or bake with --remote <user@host|alias>",
    );
    return EXIT_CODES.envMissing;
  }
  let cpuset: string | null = null;
  try {
    cpuset = readRemoteCpuset(root);
  } catch (error) {
    console.error("[cli.bake] [remote].cpuset read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote].cpuset");
    return EXIT_CODES.usage;
  }
  let samples;
  try {
    samples = enumerateBakeSamples(root, args.paths);
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      return EXIT_CODES.usage;
    }
    console.error("[cli.bake] sample enumeration failed", error);
    writeErr("cannot enumerate bake samples; see stderr log");
    return EXIT_CODES.usage;
  }
  if (samples.length === 0) {
    writeErr("bake: 0 baked, 0 skipped, 0 failed (no samples found)");
    return EXIT_CODES.ok;
  }
  const effectiveEdition = edition ?? SUPPORTED_EDITION;
  // The stamp's edition is the project's declared edition when present.
  let stampEdition: string = effectiveEdition;
  try {
    const tomlText = readFileSync(join(root, "skott.toml"), "utf8");
    stampEdition = parseSkottToml(tomlText).language?.edition ?? effectiveEdition;
  } catch (error) {
    console.error("[cli.bake] skott.toml parse failed", error);
    writeErr("invalid skott.toml; see stderr log");
    return EXIT_CODES.usage;
  }
  const result = await bakeSamples({
    root,
    samples,
    stampBase: {
      compilerRev: pin.rev,
      compilerSha256: pin.sha256,
      skottVersion: SKOTT_VERSION,
      edition: stampEdition,
    },
    edition: effectiveEdition,
    deps: {
      writeOut: args.json ? writeErr : writeOut,
      writeErr,
      kernel: seams.kernelRelease ?? osRelease(),
      ...(seams.now !== undefined ? { now: seams.now } : {}),
      ...(seams.checkFn !== undefined ? { checkFn: seams.checkFn } : {}),
      ...(compilerTree !== undefined
        ? {
            compilerOpts: {
              rev: pin.rev,
              compilerTree,
              bazelPath: env.SKOTT_BAZEL ?? "bazel",
              outputUserRoot: env.SKOTT_OUTPUT_USER_ROOT ?? join(root, ".skott", "bazel-root"),
              projectRoot: root,
              actor: "cli" as const,
              ...(cpuset !== null ? { cpuset } : {}),
              ...(seams.sandboxRunner !== undefined ? { runner: seams.sandboxRunner } : {}),
            },
          }
        : {}),
    },
  });
  return result.exit;
}
