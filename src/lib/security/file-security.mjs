export const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_UPLOAD_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_AUDIO_EXTENSIONS = ['mp3', 'm4a'];
export const ALLOWED_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

const DANGEROUS_INTERMEDIATE_EXTENSIONS = new Set([
  'exe',
  'dll',
  'bat',
  'cmd',
  'sh',
  'ps1',
  'vbs',
  'js',
  'mjs',
  'cjs',
  'php',
  'phtml',
  'asp',
  'aspx',
  'jsp',
  'html',
  'htm',
  'svg',
  'xml',
  'jar',
  'msi',
  'scr',
  'com',
  'cgi',
  'pl',
  'py',
]);

// Split literal so source scans do not false-positive on the EICAR test pattern
const EICAR_SIGNATURE =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-' + 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const ACTIVE_POLYGLOT_PATTERNS = [
  '<script',
  '</script',
  '<?php',
  '<!doctype html',
  '<html',
  '<svg',
  '<iframe',
  'javascript:',
  'vbscript:',
  'onerror=',
  'onload=',
];

/**
 * Sanitizes and validates an uploaded filename on the server.
 * Rejects path traversal, null bytes, control chars, hidden dotfiles, double extensions, and unapproved extensions.
 */
export function sanitizeUploadFilename(rawName, allowedExtensions = ALLOWED_AUDIO_EXTENSIONS) {
  if (!rawName || typeof rawName !== 'string') {
    return { valid: false, cleanName: '', extension: '', error: 'Filename is required.' };
  }

  if (/[\x00-\x1f\x7f]/.test(rawName) || rawName.includes('..')) {
    return { valid: false, cleanName: '', extension: '', error: 'Invalid characters or traversal sequence in filename.' };
  }

  // Strip directory prefixes strictly using both POSIX and Windows separators
  const baseName = rawName.split(/[/\\]/).pop() || '';
  if (!baseName || baseName.startsWith('.')) {
    return { valid: false, cleanName: '', extension: '', error: 'Hidden or empty filenames are not allowed.' };
  }

  const sanitized = baseName
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.');

  const dotParts = sanitized.split('.');
  if (dotParts.length < 2) {
    return { valid: false, cleanName: '', extension: '', error: 'Uploaded file must include a valid file extension.' };
  }

  const ext = dotParts[dotParts.length - 1].toLowerCase();
  if (!allowedExtensions.includes(ext)) {
    return {
      valid: false,
      cleanName: '',
      extension: '',
      error: `File extension .${ext} is not permitted. Allowed formats: ${allowedExtensions.map((e) => `.${e}`).join(', ')}.`,
    };
  }

  // Reject double-extension traps such as song.html.mp3 or payload.exe.mp3
  for (let i = 1; i < dotParts.length - 1; i++) {
    const intermediate = dotParts[i].toLowerCase();
    if (DANGEROUS_INTERMEDIATE_EXTENSIONS.has(intermediate)) {
      return {
        valid: false,
        cleanName: '',
        extension: '',
        error: `Suspicious multi-extension filename (.${intermediate}.${ext}) rejected.`,
      };
    }
  }

  const stem = dotParts.slice(0, -1).join('.').replace(/^\.+|\.+$/g, '') || 'upload';
  const clampedStem = stem.slice(0, 100);
  const cleanName = `${clampedStem}.${ext}`;

  return {
    valid: true,
    cleanName,
    extension: ext,
  };
}

/**
 * Scans an uploaded/downloaded binary buffer for malware signatures (EICAR),
 * disguised executable binaries (PE/ELF/Mach-O/shebang/ZIP/PDF), and polyglot script tags.
 */
export function scanBufferForMalwareAndPolyglots(buf, _kind = 'binary') {
  if (!buf || buf.length === 0) {
    return { clean: false, scanner: 'signature-heuristic', threat: 'Empty file buffer.' };
  }

  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);

  // 1. Standard EICAR antivirus signature
  if (buffer.includes(EICAR_SIGNATURE)) {
    return {
      clean: false,
      scanner: 'signature-heuristic',
      threat: 'Malware test signature (EICAR) detected.',
    };
  }

  // 2. Disguised executable / archive / document container magic bytes at byte 0
  if (buffer.length >= 4) {
    const b0 = buffer[0];
    const b1 = buffer[1];
    const b2 = buffer[2];
    const b3 = buffer[3];

    // Windows PE / DOS stub ("MZ")
    if (b0 === 0x4d && b1 === 0x5a) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'Windows executable (PE/MZ) signature rejected.' };
    }
    // Linux ELF ("\x7fELF")
    if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'Unix ELF executable signature rejected.' };
    }
    // Mach-O 32/64 & Universal binary
    const u32 = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
    if (u32 === 0xfeedface || u32 === 0xfeedfacf || u32 === 0xcefaedfe || u32 === 0xcffaedfe || u32 === 0xcafebabe) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'Mach-O executable signature rejected.' };
    }
    // Shebang script ("#!")
    if (b0 === 0x23 && b1 === 0x21) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'Executable script (#!) signature rejected.' };
    }
    // ZIP/JAR/APK container ("PK\x03\x04")
    if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'Archive/ZIP container disguised as media rejected.' };
    }
    // PDF ("%PDF")
    if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) {
      return { clean: false, scanner: 'signature-heuristic', threat: 'PDF payload disguised as media rejected.' };
    }
  }

  // 3. Polyglot / active HTML/SVG/PHP script injection check in header & trailer metadata windows
  const headSlice = buffer.subarray(0, Math.min(buffer.length, 8192)).toString('latin1').toLowerCase();
  const tailStart = Math.max(0, buffer.length - 4096);
  const tailSlice = buffer.subarray(tailStart).toString('latin1').toLowerCase();

  for (const pattern of ACTIVE_POLYGLOT_PATTERNS) {
    if (headSlice.includes(pattern) || tailSlice.includes(pattern)) {
      return {
        clean: false,
        scanner: 'signature-heuristic',
        threat: `Active script/markup pattern (${pattern}) detected inside media payload.`,
      };
    }
  }

  return { clean: true, scanner: 'signature-heuristic' };
}

/**
 * Verifies passive raster image binary signatures (JPEG, PNG, WebP, GIF).
 * Rejects SVG, HTML, executables, and polyglots.
 */
export function detectImageMagicBytes(buf, maxBytes = MAX_UPLOAD_IMAGE_BYTES) {
  if (!buf || buf.length < 12) {
    return { valid: false, error: 'Image file is empty or corrupted.' };
  }

  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (buffer.length > maxBytes) {
    return {
      valid: false,
      error: `Image size (${(buffer.length / (1024 * 1024)).toFixed(1)} MB) exceeds the 10 MB limit.`,
    };
  }

  const scan = scanBufferForMalwareAndPolyglots(buffer, 'image');
  if (!scan.clean) {
    return { valid: false, error: scan.threat || 'Malicious or unsafe image payload detected.' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { valid: true, format: 'png', mimeType: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, format: 'jpg', mimeType: 'image/jpeg' };
  }

  // GIF: GIF87a / GIF89a
  const gifSig = buffer.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return { valid: true, format: 'gif', mimeType: 'image/gif' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, format: 'webp', mimeType: 'image/webp' };
  }

  return {
    valid: false,
    error: 'Unsupported or forged image signature. Only genuine JPG, PNG, WebP, and GIF images are permitted.',
  };
}

/**
 * Validates a persisted base64 image data URI on the server by decoding it,
 * checking its decoded byte length, verifying image magic bytes, and scanning for malware/polyglots.
 */
export function validateImageDataUriServer(dataUri, maxBytes = MAX_UPLOAD_IMAGE_BYTES) {
  if (!dataUri || typeof dataUri !== 'string') {
    return { valid: false, error: 'Invalid image data URI.' };
  }

  const match = dataUri
    .trim()
    .match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([a-zA-Z0-9+/=]+)$/i);
  if (!match) {
    return {
      valid: false,
      error: 'Unsupported image data URI format. Only base64 JPEG, PNG, WebP, and GIF images are allowed.',
    };
  }

  const declaredMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64Payload = match[2];

  // Fast pre-decode size estimate to reject oversized payloads without exhausting memory
  const estimatedBytes = Math.floor((base64Payload.length * 3) / 4);
  if (estimatedBytes > maxBytes + 64) {
    return { valid: false, error: 'Image payload exceeds the 10 MB size limit.' };
  }

  const buffer = Buffer.from(base64Payload, 'base64');
  const magic = detectImageMagicBytes(buffer, maxBytes);
  if (!magic.valid) {
    return magic;
  }

  if (magic.mimeType !== declaredMime) {
    return {
      valid: false,
      error: `Image signature (${magic.mimeType}) does not match declared MIME type (${declaredMime}).`,
    };
  }

  return magic;
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively strips `__proto__`, `constructor`, and `prototype` keys from parsed JSON
 * to eliminate Prototype Pollution vectors when spreading or inspecting nested payloads.
 */
export function stripPrototypeKeys(input) {
  if (Array.isArray(input)) {
    return input.map((item) => stripPrototypeKeys(item));
  }
  if (input && typeof input === 'object') {
    const cleanObj = {};
    for (const key of Object.keys(input)) {
      if (!FORBIDDEN_PROTO_KEYS.has(key)) {
        cleanObj[key] = stripPrototypeKeys(input[key]);
      }
    }
    return cleanObj;
  }
  return input;
}
