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

/** `skott doctor`: read-only preflight; exit 3 on any fail. */
export async function runDoctorCommand(
  seams: DoctorSeams = defaultDoctorSeams(),
  writeOut: (text: string) => void = (t) => console.log(t),
): Promise<number> {
  const result = await runDoctor(seams);
  writeOut(renderDoctor(result));
  return result.exitCode;
}
