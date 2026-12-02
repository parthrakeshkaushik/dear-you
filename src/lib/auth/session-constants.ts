/**
 * Public cookie names and duration constants shared safely across client and server.
 * Contains zero credentials or signing secrets.
 */
export const SESSION_COOKIE_NAME = 'dearyou_session_expiry';
export const DURATION_COOKIE_NAME = 'dearyou_remember_duration';
export const DEFAULT_SESSION_DAYS = 14;
export const SUPPORTED_SESSION_DURATIONS = [7, 14] as const;
export type SessionDurationDays = 7 | 14;
