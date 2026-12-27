import { type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";

import { db } from "../admin";

/**
 * A buying call with an optional `requestId`: one id for one wish of the player. The answer is kept with the purchase, in the same
 * transaction, so a repeat of the id gets that answer back and pays nothing. No id (older builds): as before.
 * One document for each player, the newest TAP_RECEIPTS_KEPT answers in it: it cannot grow, costs one read, is closed to clients by
 * the vendorPurchases rule and goes with the account (deleteUserData).
 */
export const TAP_RECEIPTS_KEPT = 30;
const REQUEST_ID = /^[a-zA-Z0-9_-]{1,128}$/;
type TapReceipt = { id: string; wish: string; atMs: number; reply: object };

/** `earlier`: the answer this id already got. Else call `keep(answer)` once, after the last read. `wish` says what was bought. */
export async function openTap<T extends object>(
  transaction: Transaction, uid: string, data: unknown, wish: string,
): Promise<{ earlier: (T & { alreadyProcessed: true }) | null; keep: (reply: T) => T }> {
  const id = (data as { requestId?: unknown } | null | undefined)?.requestId;
  if (id === undefined || id === null) return { earlier: null, keep: (reply) => reply };
  if (typeof id !== "string" || !REQUEST_ID.test(id)) {
    throw new HttpsError("invalid-argument", "This order could not be read.", { rejectionCode: "invalid_request" });
  }
  const ref = db.doc(`vendorPurchases/${uid}/requests/recent`);
  const stored: unknown = (await transaction.get(ref)).data()?.receipts;
  const receipts = Array.isArray(stored) ? (stored as TapReceipt[]) : [];
  const receipt = receipts.find((row) => row.id === id);
  if (receipt && receipt.wish !== wish) {
    throw new HttpsError("failed-precondition", "That was another order. Tap again.", { rejectionCode: "sequence_conflict" });
  }
  return {
    earlier: receipt ? { ...(receipt.reply as T), alreadyProcessed: true } : null,
    keep: (reply) => {
      const row: TapReceipt = { id, wish, atMs: Date.now(), reply: JSON.parse(JSON.stringify(reply)) };
      transaction.set(ref, { receipts: [row, ...receipts].slice(0, TAP_RECEIPTS_KEPT) });
      return reply;
    },
  };
}
