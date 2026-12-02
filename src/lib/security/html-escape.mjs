/**
 * Escapes untrusted external/user text before inserting into HTML templates or offline exports.
 * Runtime-agnostic (safe in Node ESM tests, Edge runtime, browser components, and Next.js bundles).
 * @param {string | null | undefined} input
 * @returns {string}
 */
export function escapeHtml(input) {
  if (!input) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Context-aware URL sanitizer for user-controlled media attributes (`src`, CSS `url(...)`, links).
 * Permits only safe relative paths, `http:`/`https:`, `blob:`, and passive raster image/audio data URIs.
 * Blocks `javascript:`, `vbscript:`, `data:text/html`, and `data:image/svg+xml`.
 * @param {string | null | undefined} rawUrl
 * @param {{ allowAudio?: boolean }} [options]
 * @returns {string}
 */
export function sanitizeAssetUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f"'<>\\`]/.test(trimmed)) {
    return '';
  }

  // Relative internal or offline-packaged paths (forbid protocol-relative `//`)
  if (
    (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
    trimmed.startsWith('./assets/')
  ) {
    return trimmed;
  }

  if (trimmed.startsWith('blob:')) {
    return trimmed;
  }

  if (trimmed.startsWith('data:')) {
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
      return trimmed;
    }
    if (
      options.allowAudio &&
      /^data:audio\/(mpeg|mp3|mp4|x-m4a|aac|wav|x-wav|ogg);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)
    ) {
      return trimmed;
    }
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }

  return '';
}

/**
 * Sanitizes CSS color / gradient tokens before interpolation into `<style>` blocks.
 * Blocks CSS injection (`url(...)`, `;`, `{`, `}`, `<`, `>`).
 * @param {string | null | undefined} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeCssColor(value, fallback = '#FAF8F5') {
  if (!value || typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return fallback;
  if (/[;{}<>()\\]|url\s*\(|expression\s*\(/i.test(trimmed)) {
    // Allow strictly safe rgb()/rgba()/linear-gradient() only without nested url() or semicolons
    if (
      /^(rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|linear-gradient\(\s*[0-9a-zA-Z%#.,\s-]+\))$/i.test(
        trimmed
      ) &&
      !/url\s*\(|expression|</i.test(trimmed)
    ) {
      return trimmed;
    }
    return fallback;
  }
  if (/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-zA-Z]{3,20}$/.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}
