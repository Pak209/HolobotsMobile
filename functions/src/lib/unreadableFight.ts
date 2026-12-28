import { FIGHT_REPLAY_MODE } from '../shared/fightReplayContract';
import { readIssue } from '../sim/fight/replay';

/**
 * A stored live (input-log) fight this server can no longer read, because its rules changed under the same name after it was issued. It can
 * never be replayed, so it must not hold anything either. Each host asks this of an OPEN fight before a request and closes such a fight at
 * once as one that was left before FIGHT!: no win, no loss, and everything back that was paid for it. A finished fight is never asked:
 * its receipt says how it ended.
 */
export function unreadableFight(duel: unknown): boolean {
  if (!duel || typeof duel !== 'object' || (duel as { mode?: unknown }).mode !== FIGHT_REPLAY_MODE) return false;
  try { readIssue(duel); return false; } catch { return true; }
}
/** The one log line of such a closure, written after it is stored. */
export function logUnreadableFight(host: 'rival' | 'arena' | 'court' | 'wild' | 'cup' | 'expedition', fightId: string, duel: unknown): void {
  const rulesId = (duel as { rulesId?: unknown })?.rulesId;
  console.warn(JSON.stringify({ event: 'stored_fight_unreadable', host, fightId, rulesId: typeof rulesId === 'string' ? rulesId.split(':')[0] : null }));
}
