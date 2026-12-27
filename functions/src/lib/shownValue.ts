import { HttpsError } from "firebase-functions/v2/https";

/**
 * A second tap after a lost answer: the call carries the number the player saw (how many are left, or the stat), and it is spent only
 * while that is still the number. Absent (older builds; null, which the Firebase client sends for undefined): no check, as before.
 * Call it before any "you have none" refusal: the first tap may have spent the last one.
 */
export function requireShownValue(shown: unknown, stored: unknown): void {
  if (shown === undefined || shown === null || shown === Number(stored || 0)) return;
  throw new HttpsError("failed-precondition", "This changed a moment ago. Look at it again, then tap.", { rejectionCode: "stale" });
}
