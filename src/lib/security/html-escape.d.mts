export function escapeHtml(input?: string | null): string;
export function sanitizeAssetUrl(
  rawUrl?: string | null,
  options?: { allowAudio?: boolean }
): string;
export function sanitizeCssColor(value?: string | null, fallback?: string): string;
