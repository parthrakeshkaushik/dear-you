/**
 * Detects attempts to supply restricted or privileged fields (mass-assignment / privilege escalation).
 * Runtime-agnostic so backend routes and automated unit tests can share the same implementation.
 * @param {unknown} body
 * @param {readonly string[]} privilegedKeys
 * @returns {string[]}
 */
export function findDisallowedPrivilegedFields(body, privilegedKeys) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return [];
  }
  const obj = /** @type {Record<string, unknown>} */ (body);
  return privilegedKeys.filter(
    (key) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined
  );
}
