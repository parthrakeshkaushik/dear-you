export const MAX_UPLOAD_IMAGE_BYTES: number;
export const MAX_UPLOAD_AUDIO_BYTES: number;
export const ALLOWED_AUDIO_EXTENSIONS: string[];
export const ALLOWED_IMAGE_EXTENSIONS: string[];

export interface FilenameValidationResult {
  valid: boolean;
  cleanName: string;
  extension: string;
  error?: string;
}

export interface MalwareScanResult {
  clean: boolean;
  scanner: string;
  threat?: string;
}

export interface ImageMagicResult {
  valid: boolean;
  format?: 'jpg' | 'png' | 'webp' | 'gif';
  mimeType?: string;
  error?: string;
}

export function sanitizeUploadFilename(
  rawName: string | null | undefined,
  allowedExtensions?: string[]
): FilenameValidationResult;

export function scanBufferForMalwareAndPolyglots(
  buf: Buffer | Uint8Array | null | undefined,
  kind?: 'audio' | 'image' | 'binary'
): MalwareScanResult;

export function detectImageMagicBytes(
  buf: Buffer | Uint8Array | null | undefined,
  maxBytes?: number
): ImageMagicResult;

export function validateImageDataUriServer(
  dataUri: string | null | undefined,
  maxBytes?: number
): ImageMagicResult;

export function stripPrototypeKeys<T>(input: T): T;
