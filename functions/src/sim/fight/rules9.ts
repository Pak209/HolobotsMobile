/**
 * duel-rules-9 server additions (S5, 2026-11-17). Server-only: the copied Lite files (rules.ts, core.ts, paceBrain.ts, ...) stay
 * byte for byte, so the names and checks the server needs on top of them live here.
 *  - RULES_SCHEMA_9 / SIM_VERSION_9: the issued id (the Lite test-bed constant RULES_SCHEMA_9_TESTBED, same string) and its state-hash
 *    prefix. The brain guard (scripts/test-rules-brain-guard.mjs) pins a fingerprint for every RULES_SCHEMA_n export.
 *  - rules9IssueShape: a stored rules-9 issue must carry pace, phase AND jump (the server always issues all three; the Lite document
 *    keeps them optional for its test bed), and its rulesId must name duel-rules-9 exactly when the document does.
 */
import { FightTempoRules, RULES_SCHEMA_9_TESTBED, SIM_VERSION_8 } from './rules';

export const RULES_SCHEMA_9 = RULES_SCHEMA_9_TESTBED;
export const SIM_VERSION_9_STATE = SIM_VERSION_8;

export function isRules9Id(rulesId: unknown): boolean {
  return typeof rulesId === 'string' && rulesId.startsWith(RULES_SCHEMA_9 + ':');
}

/** True when a stored issue's rulesId and tempo agree on rules-9 and a rules-9 tempo carries pace + phase + jump. */
export function rules9IssueShape(rulesId: unknown, tempo: FightTempoRules | null): boolean {
  const nine = !!tempo?.pace;
  if (nine !== isRules9Id(rulesId)) return false;
  return !nine || (!!tempo!.phase && !!tempo!.jump);
}
