import { acknowledgeTournamentUnlock, readTournamentAcknowledged, tournamentUnlocks } from '../story/tournamentUnlocks';
import { readStoryFlagsTolerant, StoryError } from '../story/storyFlags';
import { sanitizeEconomyFields } from '../lib/economyFieldSanitizer';
import { recordAccountRepair } from '../lib/accountRepairAudit';
import { dailyWinsPath, rewards79Enabled, winsToday } from '../lib/rewards79';
import { catchUpHolobotLevels } from '../lib/holobotRecordRepair';
import { readPilotRank, PilotRankError } from '../account/pilotRank';
import { acknowledgeOnboarding, OnboardingError, OnboardingIntent, readOnboarding, validateOnboardingIntent } from '../lib/onboarding';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { db } from '../admin';
import { projectFirstTravelHolobot } from '../acquisition/captureOwnership';
import { readBuddyInventory } from '../lib/buddyUnits';
import { buildDesktopAccountReply, DESKTOP_ACCOUNT_V1, DESKTOP_ACCOUNT_V2, DESKTOP_ACCOUNT_V3, desktopAccountVersionOf, desktopZoneScenesOf } from './desktopAccountReply';
import { desktopPilotLookOf, readPilotLookFor, withPilotLook } from './desktopPilotLook';
import { desktopTrainingAskOf, desktopTrainingView, withTraining } from './desktopTraining';

export { DESKTOP_ACCOUNT_V1, DESKTOP_ACCOUNT_V2, DESKTOP_ACCOUNT_V3 };

/** Request `{schemaVersion?}`: missing / v1 → the deployed v1 shape; v2 → tier object; v3 → + normalised holobots with battleStats / displayStats; anything else is invalid-argument. */
export function desktopAccountVersion(data: unknown) {
  const version = desktopAccountVersionOf(data);
  if (!version) throw new HttpsError('invalid-argument', 'invalid_request', { rejectionCode: 'invalid_request' });
  return version;
}

/**
 * View of the same account used by mobile. No secondary inventory or transfer ledger.
 * DECISIONS #43/#44: also reports buddyUnits; a pilot the server has never seen is granted the
 * starter Unit here exactly once, and a #43 integer is migrated to the tier map (alongside empty travel-squad initialisation). v1 reports the TOTAL across tiers as an int (the shipped Unity build
 * parses an int); v2 / v3 report the {light, medium, heavy} object. v3 (DECISIONS #53 amendment 1 + 2):
 * see desktopAccountReply.ts.
 */
export const desktopAccountSnapshot = onCall(async request => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in to view your Holobots.');
  const version = desktopAccountVersion(request.data);
  const data = request.data as Record<string, unknown> | undefined;
  const ack = data?.operation === 'ackTournamentUnlock';
  // onboarding-host-1 (DECISIONS #72.3–#72.5): {operation:'ackOnboarding', onboarding:{advance:n} | {skip:true}}.
  const ackOnboarding = data?.operation === 'ackOnboarding';
  if (data?.operation !== undefined && data.operation !== 'snapshot' && !ack && !ackOnboarding)
    throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
  // phone-parity C1: optional zoneScenes (the scenes the client can travel to) on every operation; malformed is refused.
  const zoneScenes = desktopZoneScenesOf(data);
  if (zoneScenes === null) throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
  if (ack && Object.keys(data!).some(k => !['schemaVersion','operation','tournamentId','zoneScenes'].includes(k)))
    throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
  let onboardingIntent: OnboardingIntent | undefined;
  if (ackOnboarding) {
    if (Object.keys(data!).some(k => !['schemaVersion','operation','onboarding','zoneScenes'].includes(k)))
      throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
    try { onboardingIntent = validateOnboardingIntent(data!.onboarding); }
    catch (e) { if (e instanceof OnboardingError) throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'}); throw e; }
  }
  // pilot-look-1 (owner ruling 2): optional boolean pilotLook on the plain read only (the ack allowlists above refuse it); malformed is refused.
  const wantLook = ack || ackOnboarding ? false : desktopPilotLookOf(data);
  if (wantLook === null) throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
  // desktop-training-1: optional boolean training, by the same rule; without it the reply is unchanged.
  const wantTraining = ack || ackOnboarding ? false : desktopTrainingAskOf(data);
  if (wantTraining === null) throw new HttpsError('invalid-argument','invalid_request',{rejectionCode:'invalid_request'});
  const nowMs = Date.now();
  const userRef = db.doc(`users/${uid}`);
  // One wardrobe point read, started first and kept outside the transaction; it never rejects (null = the field is omitted).
  const lookRead = wantLook ? readPilotLookFor(db, uid) : Promise.resolve(null);
  // rewards-79: the paid wins of today, by the same rule (one point read, outside the transaction, never a reason to refuse).
  const winsRead = rewards79Enabled() ? db.doc(dailyWinsPath(uid)).get().then((s) => winsToday(s.data(), nowMs), () => undefined) : Promise.resolve(undefined);
  const answer = withPilotLook(await db.runTransaction(async tx => {
    const snapshot = await tx.get(userRef);
    if (!snapshot.exists) throw new HttpsError('not-found', 'Account profile not found.');
    const profile = snapshot.data()!;
    const inv = readBuddyInventory(profile);
    if (!inv) throw new HttpsError('unavailable', 'unavailable', { rejectionCode: 'unavailable' });
    const squad = projectFirstTravelHolobot(profile);
    // host-crawl-fixes-1: malformed legacy economy fields (firestore.rules economyFieldsSane) are clamped here too, so
    // Home load alone unblocks the account's client writes. Never raises a stored number; audited.
    const economy = sanitizeEconomyFields(profile, nowMs);
    // exp-catch-up-on-read: a Holobot still at its old-curve level with new-curve EXP is levelled up here (lib/holobotRecordRepair
    // catchUpHolobotLevels: +1 point per level, EXP kept), so Home never shows EXP past the next-level line. Audited like any repair.
    const levels = catchUpHolobotLevels(profile.holobots);
    // host-crawl-fixes-1: malformed / inconsistent story flags no longer refuse the whole snapshot (that blanked
    // HOLOS / SYNC / PILOT / ZONES and the squad LV on Home). A non-exact read is display-only: it is never persisted,
    // tournament unlocks are withheld, and every story writer / gate still reads the flags strictly and fails closed.
    const story = readStoryFlagsTolerant(profile.storyFlags), storyFlags = story.flags;
    let pilotRank;
    try { pilotRank = readPilotRank(profile.pilotRank); }
    catch (e) {
      if (e instanceof PilotRankError) throw new HttpsError('unavailable','unavailable',{rejectionCode:'unavailable'});
      throw e;
    }
    let tournamentUpdates = {};
    if (story.exact || ack) try {
      const tournamentUnlockAcknowledged = ack ? acknowledgeTournamentUnlock(profile,data?.tournamentId) : readTournamentAcknowledged(profile.tournamentUnlockAcknowledged);
      tournamentUpdates = {tournamentUnlockAcknowledged, tournamentUnlocks: tournamentUnlocks({...profile,tournamentUnlockAcknowledged})};
    } catch (e) {
      if (e instanceof StoryError) throw new HttpsError(e.code === 'invalid_request' ? 'invalid-argument' : e.code === 'not_eligible' ? 'failed-precondition' : 'unavailable',e.code,{rejectionCode:e.code});
      throw e;
    }
    let onboardingUpdates = {};
    try {
      const stored = readOnboarding(profile.onboarding);
      if (onboardingIntent) {
        const next = acknowledgeOnboarding(profile, onboardingIntent, nowMs);
        if (JSON.stringify(next) !== JSON.stringify(stored)) onboardingUpdates = {onboarding: next};
      }
    } catch (e) {
      if (e instanceof OnboardingError) throw new HttpsError(e.code === 'not_eligible' ? 'failed-precondition' : 'unavailable',e.code,{rejectionCode:e.code});
      throw e;
    }
    const changedTournamentUpdates = Object.fromEntries(Object.entries(tournamentUpdates).filter(([key,value]) => JSON.stringify(profile[key]) !== JSON.stringify(value)));
    const updates = { ...economy.updates, ...(levels.holobots ? { holobots: levels.holobots } : {}), ...changedTournamentUpdates, ...onboardingUpdates, ...inv.updates, ...squad.updates,
      ...(profile.pilotRank === undefined ? {pilotRank} : {}),
      ...(story.exact && JSON.stringify(profile.storyFlags) !== JSON.stringify(storyFlags) ? {storyFlags} : {}) };
    if (Object.keys(updates).length) tx.update(userRef, updates);
    recordAccountRepair(db, tx, uid, 'desktopAccountSnapshot', [...economy.changes, ...levels.changes], nowMs);
    const reply = buildDesktopAccountReply({ ...profile, ...updates }, uid, version, inv.units, Date.now(), zoneScenes);
    return wantTraining ? withTraining(reply, desktopTrainingView(profile, nowMs)) : reply;
  }), await lookRead);
  const paidWinsToday = await winsRead;
  return paidWinsToday === undefined ? answer : { ...answer, rewards: { ...(answer as { rewards?: object }).rewards, paidWinsToday } };
});
