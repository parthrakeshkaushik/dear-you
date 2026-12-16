/**
 * Executes a Supabase `gifts` table write while tolerating unmigrated optional columns (`PGRST204`),
 * stripping only missing PostgREST schema-cache columns that are already safely persisted in `theme_config`.
 */
export function buildSchemaFilteredPayload(
  payload: Record<string, any>,
  strippedColumns: Set<string>
): Record<string, any> {
  if (strippedColumns.size === 0) return payload;
  const filtered: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!strippedColumns.has(k)) {
      filtered[k] = v;
    }
  }
  return filtered;
}

export async function runSchemaResilientGiftMutation(
  execute: (strippedColumns: Set<string>) => PromiseLike<{ data?: any; error: any }>
): Promise<{ data?: any; error: any; strippedColumns: string[] }> {
  const stripped = new Set<string>();

  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await execute(stripped);
    if (!res.error) {
      return { data: res.data, error: null, strippedColumns: Array.from(stripped) };
    }

    const msg = String(res.error?.message || '');
    const match = msg.match(/Could not find the '([a-zA-Z0-9_]+)' column/i);
    const isSchemaColErr = res.error?.code === 'PGRST204' || Boolean(match);
    if (isSchemaColErr && match?.[1] && !stripped.has(match[1])) {
      stripped.add(match[1]);
      continue;
    }

    return { data: res.data, error: res.error, strippedColumns: Array.from(stripped) };
  }

  return { data: null, error: { message: 'Exceeded schema fallback retries.' }, strippedColumns: Array.from(stripped) };
}
