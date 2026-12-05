/**
 * pilot-look-1 (owner ruling 2, 2026-12-02): the optional `pilotLook` field of desktopAccountSnapshot.
 *
 * Request: optional boolean `pilotLook` on the plain read only (operation absent or "snapshot"). The acks
 * (ackTournamentUnlock, ackOnboarding) keep their exact key allowlists and refuse it.
 * Reply: additive top-level `pilotLook` = pilotLookView(wardrobes/{uid}) (Schemas/pilot-look-1.json), present only when it
 * was asked for AND the wardrobe document read cleanly. The snapshot never fails because of the look.
 *
 * Pure (no firebase import): the db is a parameter, so tests pass a fake.
 */
import { pilotLookView, type PilotLookView } from '../lib/wardrobe';

export type { PilotLookView };

/** Request `pilotLook`: absent → false; a boolean → itself; anything else → null (the callable answers invalid_request). */
export function desktopPilotLookOf(data: unknown): boolean | null {
  const raw = data && typeof data === 'object' ? (data as Record<string, unknown>).pilotLook : undefined;
  if (raw === undefined) return false;
  return typeof raw === 'boolean' ? raw : null;
}

/** The one Firestore call this module makes (firebase-admin's Firestore satisfies it). */
export type PilotLookDb = { doc(path: string): { get(): Promise<{ exists: boolean; data(): unknown }> } };

/**
 * One point read of wardrobes/{uid}, made outside the snapshot transaction. Never rejects: a failed read or a malformed
 * document gives null (the field is omitted). No document gives the never-saved view (saved.city false).
 */
export async function readPilotLookFor(db: PilotLookDb, uid: string): Promise<PilotLookView | null> {
  try {
    const snap = await db.doc(`wardrobes/${uid}`).get();
    return pilotLookView(snap.exists ? snap.data() : undefined);
  } catch {
    return null;
  }
}

/** Adds `pilotLook` (as the last key) only when look !== null; with null it returns the reply itself, unchanged. */
export function withPilotLook<T extends object>(reply: T, look: PilotLookView | null): T | (T & { pilotLook: PilotLookView }) {
  return look === null ? reply : { ...reply, pilotLook: look };
}
