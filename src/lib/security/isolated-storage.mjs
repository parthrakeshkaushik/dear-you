import path from 'node:path';

/**
 * Resolves a validated `gift-audio/<folderId>/<filename>` custom upload path strictly inside
 * an isolated non-executable directory outside `public/` (`.private-storage/` by default).
 */
export function resolveIsolatedStorageFilePath(storagePath, rootDirName = '.private-storage') {
  if (!storagePath || typeof storagePath !== 'string') return null;
  if (storagePath.includes('..') || storagePath.includes('\0') || storagePath.includes('\\')) {
    return null;
  }
  if (!/^(?:gift-audio|gift-photos)\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(storagePath)) {
    return null;
  }

  const baseDir = path.resolve(process.cwd(), rootDirName);
  const resolved = path.resolve(baseDir, storagePath);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }

  return resolved;
}
