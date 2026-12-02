/**
 * Validates whether a string is a standard RFC4122 UUID.
 * Runtime-agnostic (safe for Node, Edge Middleware, and Client Components).
 * @param {string | null | undefined} val
 * @returns {boolean}
 */
export function isValidUuid(val) {
  if (!val || typeof val !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    val.trim()
  );
}
