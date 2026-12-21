// Generated MCP tool-list snapshot parsing (E06-S08 AC1), extracted from
// `data/index.ts#getTools` so the fail-closed branches are unit-testable
// in plain Node (the data seam imports `astro:content`). The snapshot is
// written by `scripts/gen-tools.ts` from the real server's `tools/list`;
// a missing, malformed, or empty snapshot fails with a NAMED error —
// never a raw throw, never a silent empty list.

export const GENERATED_TOOLS_PATH = 'site/src/data/generated/tools.json';

/** Named error for an absent generated snapshot. */
export function missingGeneratedToolsError() {
  return new Error(
    `[data.getTools] generated tool list missing: ${GENERATED_TOOLS_PATH} (run \`node scripts/gen-tools.ts\`)`,
  );
}

/**
 * Parse generated-snapshot text (null/undefined = file absent, as
 * `readFirstExisting` in the data seam returns) into tool records with
 * `schemaIn`/`schemaOut` stringified for display.
 * @param {string | null | undefined} text
 */
export function parseGeneratedTools(text) {
  if (text === null || text === undefined) throw missingGeneratedToolsError();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error('[data.getTools] generated tool list is not valid JSON', { cause: error });
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Array.isArray(parsed.tools) ||
    parsed.tools.length === 0
  ) {
    throw new Error('[data.getTools] generated tool list has no tools (fail closed)');
  }
  return parsed.tools.map((tool) => {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) {
      throw new Error(
        '[data.getTools] generated tool list is malformed: tool entry is not an object (fail closed)',
      );
    }
    return {
      ...tool,
      schemaIn: JSON.stringify(tool.inputSchema, null, 2),
      schemaOut: JSON.stringify(tool.outputSchema, null, 2),
    };
  });
}
