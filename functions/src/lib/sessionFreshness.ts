/**
 * Whether a signed-in session is still valid for a user record: the Admin SDK's own revocation rule (verifyIdToken with
 * checkRevoked), applied to the `auth_time` (seconds) of the caller's ID token. A record without a valid-from time has no limit.
 *
 * Pure module: no firebase imports, safe to import from tests.
 */
export function sessionStillValid(user: { disabled?: boolean; tokensValidAfterTime?: string }, authTimeSeconds: unknown): boolean {
  if (user.disabled === true) return false;
  if (!user.tokensValidAfterTime) return true;
  const validAfterMs = Date.parse(user.tokensValidAfterTime);
  return Number.isFinite(validAfterMs) && typeof authTimeSeconds === "number" && authTimeSeconds * 1000 >= validAfterMs;
}
