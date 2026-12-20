import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CompilerPinSchema, type CompilerPin } from "@skott-lang/protocol";

/**
 * Read the single compiler pin from `<projectRoot>/skott.toml`
 * `[compiler]` (no `compiler.lock`). Line-based extraction of the three
 * pinned keys, validated by the protocol zod schema — a branch-name rev
 * therefore fails here with the schema's message.
 */
export function readCompilerPin(projectRoot: string): CompilerPin {
  const file = join(projectRoot, "skott.toml");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    console.error(`[cli.pin] reading ${file} failed`, error);
    throw new Error(`cannot read ${file} (no skott.toml project here?)`);
  }
  const lines = text.split("\n");
  const sectionLines: string[] = [];
  let inCompiler = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inCompiler = trimmed === "[compiler]";
    else if (inCompiler) sectionLines.push(line);
  }
  const section = sectionLines.join("\n");
  const get = (key: string): string => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(section);
    if (m === null) throw new Error(`skott.toml [compiler] is missing ${key} = "..."`);
    return m[1] ?? "";
  };
  return CompilerPinSchema.parse({ repo: get("repo"), rev: get("rev"), sha256: get("sha256") });
}
