/**
 * Dear You — Audio Validation and Processing Utilities
 * 
 * Enforces strict security, file size (max 10MB), duration (max 5 minutes),
 * magic byte authentication, and playback trimming constraints.
 */

import { scanBufferForMalwareAndPolyglots } from '../security/file-security.mjs';

export const MAX_AUDIO_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_AUDIO_DURATION_SECONDS = 300; // 5 minutes (300 seconds)
export const MIN_TRIM_DURATION_SECONDS = 5; // Minimum 5 seconds for trimmed segment

const ALLOWED_M4A_BRANDS = new Set([
  'M4A ',
  'M4B ',
  'M4P ',
  'mp42',
  'mp41',
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'f4a ',
]);

export interface AudioValidationResult {
  valid: boolean;
  error?: string;
  detectedFormat?: 'mp3' | 'm4a';
}

export interface TrimValidationResult {
  valid: boolean;
  error?: string;
  startTime: number;
  endTime?: number;
}

function isValidMpegAudioFrame(buffer: Buffer, offset: number): boolean {
  if (offset + 3 >= buffer.length) return false;
  const b0 = buffer[offset];
  const b1 = buffer[offset + 1];
  const b2 = buffer[offset + 2];

  // Frame sync (11 bits set)
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return false;

  const version = (b1 >> 3) & 0x03; // 1 = reserved
  const layer = (b1 >> 1) & 0x03; // 0 = reserved, 1 = Layer III (MP3)
  const bitrateIdx = (b2 >> 4) & 0x0f; // 0 = free, 15 = bad
  const sampleRateIdx = (b2 >> 2) & 0x03; // 3 = reserved

  return (
    version !== 1 &&
    layer === 1 &&
    bitrateIdx > 0 &&
    bitrateIdx < 15 &&
    sampleRateIdx !== 3
  );
}

/**
 * Validate audio file buffer format by checking strict magic bytes, container bounds,
 * and malware/polyglot signatures, preventing disguised executables or scripts.
 */
export function validateAudioBufferMagicBytes(buffer: Buffer): AudioValidationResult {
  if (!buffer || buffer.length < 12) {
    return { valid: false, error: 'Audio file is empty or corrupted.' };
  }

  if (buffer.length > MAX_AUDIO_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: `Audio file size (${(buffer.length / (1024 * 1024)).toFixed(1)} MB) exceeds the maximum limit of 10 MB.`,
    };
  }

  // Malware, executable binary, and polyglot script scan
  const scan = scanBufferForMalwareAndPolyglots(buffer, 'audio');
  if (!scan.clean) {
    return {
      valid: false,
      error: scan.threat || 'Uploaded audio failed malware and payload security screening.',
    };
  }

  // 1. Check MP3: ID3v2 header ("ID3" + valid version 2..4 + synchsafe size bytes)
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    const majorVersion = buffer[3];
    const revision = buffer[4];
    const synchsafeValid =
      (buffer[6] & 0x80) === 0 &&
      (buffer[7] & 0x80) === 0 &&
      (buffer[8] & 0x80) === 0 &&
      (buffer[9] & 0x80) === 0;
    if (majorVersion >= 2 && majorVersion <= 4 && revision !== 0xff && synchsafeValid) {
      return { valid: true, detectedFormat: 'mp3' };
    }
    return {
      valid: false,
      error: 'Corrupted or forged ID3v2 audio header detected.',
    };
  }

  // 2. Check MP3: MPEG Layer III Sync Frame at offset 0 or strictly following leading zero padding
  let paddingOffset = 0;
  while (paddingOffset < Math.min(buffer.length - 4, 64) && buffer[paddingOffset] === 0x00) {
    paddingOffset++;
  }
  if (isValidMpegAudioFrame(buffer, paddingOffset)) {
    return { valid: true, detectedFormat: 'mp3' };
  }

  // 3. Check M4A / MP4 Audio: ISO BMFF `ftyp` box strictly at bytes 4..7 with approved audio brand
  if (
    buffer.length >= 16 &&
    buffer[4] === 0x66 &&
    buffer[5] === 0x74 &&
    buffer[6] === 0x79 &&
    buffer[7] === 0x70
  ) {
    const boxSize = buffer.readUInt32BE(0);
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (boxSize >= 16 && boxSize <= 1024 && ALLOWED_M4A_BRANDS.has(brand)) {
      return { valid: true, detectedFormat: 'm4a' };
    }
    return {
      valid: false,
      error: 'Unsupported M4A/MP4 container brand or malformed ftyp header.',
    };
  }

  return {
    valid: false,
    error: 'Unsupported audio format. Only genuine MP3 and M4A audio files are supported.',
  };
}

/**
 * Validate playback range trimming parameters
 */
export function validatePlaybackTrim(
  startTime?: number,
  endTime?: number,
  totalDuration?: number
): TrimValidationResult {
  const start = typeof startTime === 'number' && !isNaN(startTime) ? Math.max(0, startTime) : 0;
  
  if (typeof endTime === 'undefined' || endTime === null || isNaN(endTime)) {
    return { valid: true, startTime: start, endTime: undefined };
  }

  if (totalDuration && totalDuration > 0 && start >= totalDuration) {
    return {
      valid: false,
      error: `Playback start time (${start}s) cannot be greater than or equal to total song duration (${totalDuration}s).`,
      startTime: 0,
    };
  }

  if (endTime <= start) {
    return {
      valid: false,
      error: 'Playback end time must be greater than start time.',
      startTime: start,
      endTime,
    };
  }

  if (endTime - start < MIN_TRIM_DURATION_SECONDS) {
    return {
      valid: false,
      error: `Selected music segment must be at least ${MIN_TRIM_DURATION_SECONDS} seconds long.`,
      startTime: start,
      endTime,
    };
  }

  if (totalDuration && totalDuration > 0 && endTime > totalDuration + 1) {
    return {
      valid: false,
      error: `Playback end time (${endTime}s) cannot exceed total song duration (${totalDuration}s).`,
      startTime: start,
      endTime: totalDuration,
    };
  }

  return { valid: true, startTime: start, endTime };
}

/**
 * Client-side file validation before uploading
 */
export function validateClientAudioFile(file: File): { valid: boolean; error?: string } {
  if (!file) {
    return { valid: false, error: 'No audio file selected.' };
  }

  // Check file size
  if (file.size > MAX_AUDIO_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the maximum allowed limit of 10 MB.`,
    };
  }

  // Check file extension
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension !== 'mp3' && extension !== 'm4a') {
    return {
      valid: false,
      error: 'Invalid file format. Please upload an MP3 (.mp3) or M4A (.m4a) audio file.',
    };
  }

  return { valid: true };
}
