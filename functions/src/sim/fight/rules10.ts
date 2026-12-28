/**
 * duel-rules-10 server additions (rules.ts and core.ts carry the rules themselves): the id check, the shape of a stored issue, and the
 * lessons a verified fight has shown (read from the host's own replay, never reported by a client).
 */
import { EventKind, Outcome } from './contracts';
import type { FightCore, FightEvent } from './core';
import { koCpuFromIssue } from './koBrain';
import { FightTempoRules, RULES_SCHEMA_10 } from './rules';
import { rules9IssueShape } from './rules9';

export function isRules10Id(rulesId: unknown): boolean {
  return typeof rulesId === 'string' && rulesId.startsWith(RULES_SCHEMA_10 + ':');
}

/** The lessons, one bit each: guarded late (a PARRY), landed a counter, got the breath back. */
export const DuelLesson = { Guard: 1, Counter: 2, Breathe: 4 } as const;
export const DUEL_LESSONS_ALL = 7;

type CpuBlock = { ko?: unknown; lesson?: unknown };
/** True when a stored issue's rulesId and tempo name the same rules. A rules-10 issue carries pace + phase + jump + ko, the CPU's rates and
 * the lesson bits; an issue of any older version carries none of that. */
export function liveIssueShape(rulesId: unknown, tempo: FightTempoRules | null, issue: { cpu?: CpuBlock; lessonBits?: unknown }): boolean {
  if (!tempo?.ko) return !isRules10Id(rulesId) && rules9IssueShape(rulesId, tempo);
  if (!isRules10Id(rulesId) || !tempo.pace || !tempo.phase || !tempo.jump || !issue.cpu) return false;
  if (!Number.isSafeInteger(issue.lessonBits) || (issue.lessonBits as number) < 0 || (issue.lessonBits as number) > DUEL_LESSONS_ALL) return false;
  try { koCpuFromIssue(issue.cpu); return true; } catch { return false; }
}

/** Follows a replayed fight tick by tick and says which lessons the player (side 0) showed in it. */
export class LessonWatch {
  bits = 0;
  private low = false; private seen = 0;
  tick(core: FightCore): void {
    if (!core.ko) return;
    for (; this.seen < core.events.length; this.seen++) this.event(core.events[this.seen]);
    const f = core.F[0];
    if (f.sta < core.rules.breakLinePm) this.low = true;
    else if (this.low && f.sta * 10 >= f.staMax * 7) { this.bits |= DuelLesson.Breathe; this.low = false; }
  }
  private event(e: FightEvent): void {
    if (e.kind === EventKind.Contact) {
      if (e.side === 1 && e.outcome === Outcome.Perfect) this.bits |= DuelLesson.Guard;
      if (e.side === 0 && e.outcome === Outcome.Hit && e.counter) this.bits |= DuelLesson.Counter;
      if (e.side === 1 && (e.outcome === Outcome.Hit || e.outcome === Outcome.GuardBreak)) this.low = false;
    } else if (e.side === 0 && (e.kind === EventKind.RockEnd || e.kind === EventKind.Swap || e.kind === EventKind.ForcedSwap)) {
      this.low = false;   // breath that ROCKED gave back, or another Holobot's, is not this lesson
    }
  }
}
