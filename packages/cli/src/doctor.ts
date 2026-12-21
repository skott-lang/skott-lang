import { defaultDoctorSeams, runDoctor, type DoctorResult, type DoctorSeams } from "@skott-lang/compiler-adapter";

/** Render a doctor result as ok/fail lines with fix hints for failures. */
export function renderDoctor(result: DoctorResult): string {
  const lines = result.checks.map((c) => {
    const head = `${c.ok ? "ok  " : "fail"}  ${c.label}: ${c.detail}`;
    return !c.ok && c.hint !== undefined ? `${head} — hint: ${c.hint}` : head;
  });
  lines.push(`unsandboxed mode available: ${result.unsandboxedAvailable === true ? "yes" : "no"}`);
  lines.push(result.ok ? "doctor: all checks ok" : "doctor: failures above (exit 3) — fix hints shown");
  return lines.join("\n");
}

/**
 * `skott doctor`: read-only preflight; exit 3 on any fail.
 * Under `--json` (E03-S11 AC2) stdout carries one NDJSON event per
 * check and the human render goes to stderr (the final object is
 * emitted by the caller in index.ts).
 */
export async function runDoctorCommand(
  seams: DoctorSeams = defaultDoctorSeams(),
  writeOut: (text: string) => void = (t) => console.log(t),
  opts: { json?: boolean; writeErr?: (text: string) => void } = {},
): Promise<number> {
  const result = await runDoctor(seams);
  if (opts.json === true) {
    for (const c of result.checks) {
      writeOut(JSON.stringify({ event: "doctor-check", id: c.id, label: c.label, ok: c.ok, detail: c.detail, ...(c.hint !== undefined ? { hint: c.hint } : {}) }));
    }
    (opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`)))(renderDoctor(result));
  } else {
    writeOut(renderDoctor(result));
  }
  return result.exitCode;
}
