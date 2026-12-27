import { DocumentReference, FieldPath, FieldValue, Firestore } from "firebase-admin/firestore";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";

import { auth, db } from "../admin";
import { removePresence } from "../presence/presenceStore";
import { PVP_ROOM_SEATS } from "../pvp/pvpRoomFighters";
import { roomWithoutPilot } from "../pvp/pvpRoomRetire";
import { FIGHT_PLAUSIBILITY_COLLECTION } from "../rival/rivalBattleStore";

/**
 * Every Firestore tree keyed by the pilot's uid. users/{uid} covers its own
 * subcollections; the server-only trees live outside it (DECISIONS #43
 * rival battles + open-battle ledger, #40 wild sessions + receipts, #46 intro
 * quest state, #47 Buddy Unit purchase receipts, #53 amendment 1 HoloZone runs,
 * #57 Arena activity lease, durable matches, entry/settlement receipts, tournament brackets, and the
 * host-crawl-fixes-1 accountRepairs audit trail, the early-progression-1 firstWinOfDay ledger, the city-daily-1 district pickup ledger; workshopHeals/{uid} also holds
 * the workshop-daily-1 day marker, removed with its receipts; desktop-telemetry-1's telemetry/{uid} with its telemetryBatches and
 * telemetryCrashes); the travel squad receipts, the day's PvP list and the public leaderboard row (its trigger follows later and may
 * fail). Documents in shared collections name the pilot in a field: deleteSharedTraces.
 */
export async function deleteUserData(firestore: Firestore, uid: string): Promise<void> {
  for (const path of [`users/${uid}`, `rivalBattles/${uid}`, `wildEncounterSessions/${uid}`, `introQuests/${uid}`, `vendorPurchases/${uid}`, `wardrobes/${uid}`, `holoZoneRuns/${uid}`, `itemInventories/${uid}`, `storyProgress/${uid}`, `arenaMatches/${uid}`, `arenaBrackets/${uid}`, `duelHealingRuns/${uid}`, `workshopHeals/${uid}`, `workshopCrafts/${uid}`, `missionBoards/${uid}`, `cupPrizes/${uid}`, `accountRepairs/${uid}`, `firstWinOfDay/${uid}`, `wildDuels/${uid}`, `cityDailyPickups/${uid}`, `telemetry/${uid}`, `travelSquadCommands/${uid}`, `pvpDaily/${uid}`, `leaderboard/${uid}`]) {
    await firestore.recursiveDelete(firestore.doc(path));
  }
  // Grant verification checks profile existence; deletion fails closed even if cleanup retries.
  await firestore.recursiveDelete(firestore.doc(`townGrantPilots/${uid}`));
  const grants = await firestore.collection('townGrants').where('uid', '==', uid).get();
  for (const grant of grants.docs) await grant.ref.delete();
  await deleteSharedTraces(firestore, uid);
  // Profile is gone first: a racing heartbeat must re-read the absent profile and cannot resurrect the row.
  await removePresence(firestore, uid);
}

/** What an invited pilot's `referredBy` holds once the inviter is gone. A text keeps "one code for each account"; no account has this id. */
const DELETED_REFERRER = "deleted_account";

/**
 * What names this pilot outside the trees above. The PvP queue entries and the fight flags are about this pilot alone and go. A PvP
 * room belongs to the other pilot too and stays without this one (pvp/pvpRoomRetire.ts). Safe to run again after a break.
 */
async function deleteSharedTraces(firestore: Firestore, uid: string): Promise<void> {
  const naming = async (collection: string, field: string) => (await firestore.collection(collection).where(field, "==", uid).get()).docs.map((row) => row.ref);
  for (const ref of await naming("battle_pool_entries", "userId")) await ref.delete();
  for (const ref of await naming(FIGHT_PLAUSIBILITY_COLLECTION, "uid")) await ref.delete();
  for (const seat of ["p1", "p2"]) {
    for (const ref of await naming("battle_rooms", `players.${seat}.uid`)) await leaveRoom(firestore, ref, uid);
  }
  for (const ref of await naming("users", "referredBy")) {
    await firestore.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.referredBy === uid) tx.update(ref, { referredBy: DELETED_REFERRER });
    });
  }
}

/** In one transaction with the room's host-minted seats: the other pilot's app may be writing to the room at the same time. */
async function leaveRoom(firestore: Firestore, roomRef: DocumentReference, uid: string): Promise<void> {
  const seatsRef = firestore.doc(`${PVP_ROOM_SEATS}/${roomRef.id}`);
  await firestore.runTransaction(async (tx) => {
    const [room, seats] = await tx.getAll(roomRef, seatsRef);
    const kept = room.exists ? roomWithoutPilot(room.data()!, uid) : null;
    if (kept) {
      tx.set(roomRef, kept);
      if (seats.exists) tx.update(seatsRef, new FieldPath("byUid", uid), FieldValue.delete());
    } else {
      tx.delete(roomRef);
      tx.delete(seatsRef);
    }
  });
}

/** An update, so a login without a profile gets none: a deletion that breaks off after this must leave it able to choose a Holobot. */
async function clearUserPresence(uid: string): Promise<void> {
  await db.doc(`users/${uid}`).update({ pvpPresence: null }).catch(() => undefined);
}

/**
 * Identity (critic review 2026-10-17 S11): the callable's verified request.auth, or — only when the callable carried
 * no auth context — an ID token in the data field verified WITH checkRevoked, so a token from a revoked or
 * signed-out session cannot delete the account. Nothing is cleared or deleted before the identity resolves.
 */
async function handleDeleteUserAccount(request: CallableRequest): Promise<{ success: boolean }> {
  let uid = request.auth?.uid;

  if (!uid) {
    const idToken = typeof request.data?.idToken === "string" ? request.data.idToken : "";
    if (!idToken) {
      throw new HttpsError("unauthenticated", "You must be signed in to delete your account.");
    }

    try {
      const decoded = await auth.verifyIdToken(idToken, true);
      uid = decoded.uid;
    } catch (error) {
      throw new HttpsError("unauthenticated", "Your session could not be verified. Please sign in again.");
    }
  }

  if (!uid) {
    throw new HttpsError("unauthenticated", "You must be signed in to delete your account.");
  }

  await clearUserPresence(uid);

  try {
    await deleteUserData(db, uid);
  } catch (error) {
    throw new HttpsError("internal", "Some of your data could not be deleted yet. Please try again.");
  }

  try {
    await auth.deleteUser(uid);
  } catch (error) {
    throw new HttpsError("internal", "Your login could not be deleted yet. Please try again.");
  }

  return { success: true };
}

// timeoutSeconds: the steps run one after another, and a pilot with many matches can need more than the default minute.
export const deleteUserAccountV2 = onCall(
  { region: "us-central1", invoker: "public", timeoutSeconds: 300 },
  handleDeleteUserAccount,
);
