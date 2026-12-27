/** Folded into the single activity-guard module (PR #78 merge, rule 1). */
import {RepairError} from './repairItems';
export {ActivityError, arenaOpen, cupRefusal, duelOpen, leaseHolder} from './arenaActivity';
/** The details of a refused heal: the code, and the live cup when that is the cause. Other numbers a refusal carries are not for these callables. */
export function healRefusalDetails(e: unknown): Record<string, unknown> {
  return e instanceof RepairError ? { ...(e.extra?.reason === 'cup_open' ? e.extra : {}), rejectionCode: e.code } : {};
}
