/**
 * desktop-training-1: the optional `training` field of desktopAccountSnapshot, the running drill as the host keeps it.
 *
 * Request: optional boolean `training` on the plain read only (operation absent or "snapshot"), the pilotLook rule. The acks
 * (ackTournamentUnlock, ackOnboarding) keep their exact key allowlists and refuse it.
 * Reply: top-level `training`, present only when it was asked for AND the stored record read cleanly:
 *   null                                      no drill runs or waits
 *   {courseId, holobotName, endsAtMs, ready}  the one drill; ready true = it has run out and waits to be collected
 * ready is judged on the host clock, so a wrong client clock cannot call a drill done. No time that counts down is sent: Unity
 * compares whole snapshots (AccountDashboardHostProvider.Diff) and would redraw its pages at every read.
 * A client that does not ask gets the reply it got before, byte for byte. Read only: nothing is written, and claimTrainingSession
 * stays the only judge of a claim.
 *
 * Only the server's own record (progressionTimers.training) is read, never the client-written rewardSystem.activeTraining.
 * Pure (no firebase import), safe to import from tests.
 */
import { PROGRESSION_TIMERS_FIELD, readProgressionTimers } from '../lib/progressionTimers';

export type DesktopTrainingView = { courseId: string; holobotName: string; endsAtMs: number; ready: boolean };

/** Request `training`: absent → false; a boolean → itself; anything else → null (the callable answers invalid_request). */
export function desktopTrainingAskOf(data: unknown): boolean | null {
  const raw = data && typeof data === 'object' ? (data as Record<string, unknown>).training : undefined;
  if (raw === undefined) return false;
  return typeof raw === 'boolean' ? raw : null;
}

/** The drill, null for none, undefined when the stored record is malformed: the field is then left out and the snapshot still answers. */
export function desktopTrainingView(profile: Record<string, unknown>, nowMs: number): DesktopTrainingView | null | undefined {
  try {
    const run = readProgressionTimers(profile[PROGRESSION_TIMERS_FIELD]).training;
    return run ? { courseId: run.courseId, holobotName: run.holobotName, endsAtMs: run.endsAtMs, ready: nowMs >= run.endsAtMs } : null;
  } catch {
    return undefined;
  }
}

/** Adds `training` as the last key of `reply`; with undefined it returns the reply itself, unchanged. */
export function withTraining<T extends object>(reply: T, training: DesktopTrainingView | null | undefined): T | (T & { training: DesktopTrainingView | null }) {
  return training === undefined ? reply : { ...reply, training };
}
