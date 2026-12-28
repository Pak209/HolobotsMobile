/**
 * HOLOCITY_APP_CHECK names the groups of callables that refuse a call without a valid App Check token, as a comma list; unset = none,
 * today's behaviour. Firebase checks the token before the handler runs and fills `request.app` only for a valid one.
 */
import { HttpsError } from "firebase-functions/v2/https";

export const APP_CHECK_FLAG = "HOLOCITY_APP_CHECK";
/** Callables that only the phone app should use. A group the desktop or web client also calls needs a provider there first. */
export type AppCheckGroup = "fitness" | "referral";

/** First line of a callable: app_check_required, before anything is read. */
export function requireAppCheck(request: { app?: unknown }, group: AppCheckGroup): void {
  const enforced = (process.env[APP_CHECK_FLAG] ?? "").split(",").some((entry) => entry.trim() === group);
  if (enforced && !request.app) {
    throw new HttpsError("failed-precondition", "app_check_required", { rejectionCode: "app_check_required" });
  }
}
