import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import {
  SyncMoveError, syncMoveHttpsCode, transactEquipSyncMove, transactUnlockSyncMove, validateEquipSyncMoveRequest, validateUnlockSyncMoveRequest,
} from "../lib/signatureMoves";

/**
 * Signature Specials (lib/signatureMoves): the Move Lab SPECIAL slot purchase and the SPECIAL I toggle. users/{uid}.holobots is
 * server-only (firestore.rules), so both run here in a transaction on the stored doc; nothing in the request is trusted beyond
 * which Holobot and which move.
 *
 * unlockSyncMove { holobotId, moveId } -> { schemaVersion: 'sync-move-1', holobotId, moveId, cost, alreadyUnlocked, syncPoints, syncMove }
 * equipSyncMove  { holobotId, equipped: 'standard' | moveId } -> { schemaVersion: 'sync-move-1', holobotId, equipped, changed, syncMove }
 * Refusals: HttpsError with details.rejectionCode = invalid_request | not_owned | wrong_move | special_rank_required | not_enough_sp |
 * not_unlocked | unavailable (see lib/signatureMoves syncMoveHttpsCode for the HttpsError code).
 */
function rethrow(error: unknown): never {
  if (error instanceof SyncMoveError) {
    throw new HttpsError(syncMoveHttpsCode(error.code), error.message, { rejectionCode: error.code, ...(error.detail ?? {}) });
  }
  throw error;
}

export const unlockSyncMove = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "You must be signed in to unlock Signature moves.");
  let command;
  try { command = validateUnlockSyncMoveRequest(request.data); } catch (error) { rethrow(error); }
  const userRef = db.doc(`users/${uid}`);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) throw new HttpsError("not-found", "User profile not found.", { rejectionCode: "unavailable" });
    try {
      const result = transactUnlockSyncMove(snapshot.data() ?? {}, command);
      if (result.updates) transaction.set(userRef, result.updates, { merge: true });
      return result.reply;
    } catch (error) { rethrow(error); }
  });
});

export const equipSyncMove = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "You must be signed in to equip Signature moves.");
  let command;
  try { command = validateEquipSyncMoveRequest(request.data); } catch (error) { rethrow(error); }
  const userRef = db.doc(`users/${uid}`);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) throw new HttpsError("not-found", "User profile not found.", { rejectionCode: "unavailable" });
    try {
      const result = transactEquipSyncMove(snapshot.data() ?? {}, command);
      if (result.updates) transaction.set(userRef, result.updates, { merge: true });
      return result.reply;
    } catch (error) { rethrow(error); }
  });
});
