import path from 'node:path';
export { isValidUuid } from './uuid.mjs';

/**
 * Safely resolves a relative path inside `public/` (or a specific subdirectory of `public/`)
 * and rejects any path traversal (`..`, null bytes, absolute escapes) outside that root.
 */
export function resolveSafePublicFilePath(
  relativePath?: string | null,
  allowedSubdir: string = ''
): string | null {
  if (!relativePath || typeof relativePath !== 'string') return null;
  if (relativePath.includes('\0') || relativePath.includes('..')) return null;

  const cleanSubdir = allowedSubdir.replace(/^[/\\]+|[/\\]+$/g, '');
  const baseDir = cleanSubdir
    ? path.resolve(process.cwd(), 'public', cleanSubdir)
    : path.resolve(process.cwd(), 'public');

  const trimmed = relativePath.replace(/^[/\\]+/, '');
  if (!trimmed) return null;

  const resolved = path.resolve(baseDir, trimmed);
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    return null;
  }

  return resolved;
}

/**
 * Validates custom uploaded audio storage paths so they strictly stay inside `gift-audio/<folder>/<file>`.
 */
export function isSafeCustomStoragePath(storagePath?: string | null): boolean {
  if (!storagePath || typeof storagePath !== 'string') return false;
  if (storagePath.includes('..') || storagePath.includes('\0') || storagePath.includes('\\')) {
    return false;
  }
  return /^gift-audio\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(storagePath);
}

/**
 * Validates custom uploaded photo storage paths so they strictly stay inside `gift-photos/<folder>/<file>`.
 */
export function isSafeCustomPhotoPath(storagePath?: string | null): boolean {
  if (!storagePath || typeof storagePath !== 'string') return false;
  if (storagePath.includes('..') || storagePath.includes('\0') || storagePath.includes('\\')) {
    return false;
  }
  return /^gift-photos\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(storagePath);
}

/**
 * Validates remote asset URLs against SSRF targets (localhost, loopback, link-local metadata, private RFC1918 CIDRs).
 */
export function isSafeRemoteAssetUrl(urlStr?: string | null): boolean {
  if (!urlStr || typeof urlStr !== 'string') return false;

  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }

    // Require https in production for external fetches
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      return false;
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '::'
    ) {
      return false;
    }

    // Block IPv4 loopback, link-local (AWS/GCP metadata 169.254.x.x), and private networks
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
      const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
      if (
        a === 127 || // 127.0.0.0/8
        a === 10 || // 10.0.0.0/8
        a === 0 || // 0.0.0.0/8
        (a === 169 && b === 254) || // 169.254.0.0/16 metadata
        (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
        (a === 192 && b === 168) || // 192.168.0.0/16
        (a === 100 && b >= 64 && b <= 127) // 100.64.0.0/10 CGNAT
      ) {
        return false;
      }
    }

    // Block IPv6 private/link-local/loopback literals
    if (
      host.includes(':') &&
      (host.startsWith('fc') ||
        host.startsWith('fd') ||
        host.startsWith('fe80') ||
        host.startsWith('::ffff:127.') ||
        host.startsWith('::ffff:10.') ||
        host.startsWith('::ffff:169.254.') ||
        host.startsWith('::ffff:192.168.'))
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Sanitizes redirect destination paths to prevent Open Redirects.
 * Only permits relative paths inside this application (e.g. `/admin`).
 */
export function sanitizeRedirectPath(
  nextPath?: string | null,
  fallback: string = '/admin'
): string {
  if (!nextPath || typeof nextPath !== 'string') return fallback;
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export { escapeHtml } from './html-escape.mjs';

/**
 * Allowlist of passive raster image & audio MIME types permitted when packaging remote assets.
 * Intentionally excludes active/scriptable formats such as SVG, HTML, XML, and JavaScript.
 */
export const SAFE_REMOTE_ASSET_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
]);
