export const GENERATED_TOOLS_PATH: string;
export interface GeneratedToolRecord {
  name: string;
  purpose: string;
  tier: 'Read-only' | 'Sandboxed run' | 'Project write';
  protocolTier: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  schemaIn: string;
  schemaOut: string;
  [key: string]: unknown;
}
export function missingGeneratedToolsError(): Error;
export function parseGeneratedTools(text: string | null | undefined): GeneratedToolRecord[];
