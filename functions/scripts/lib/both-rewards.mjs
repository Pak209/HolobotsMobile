// rewards-79 (src/lib/rewards79.ts) changes numbers that older tests state. Such a test runs twice, with the switch off and on, whatever the
// environment says; its body gets the new numbers, or null for the old ones, and says for both what it expects.
import { createRequire } from 'node:module';
import { withFlagsAsync } from './flag-env.mjs';
const { REWARDS_79 } = createRequire(import.meta.url)('../../lib/lib/rewards79.js');
export function bothRewards(test, name, body) {
  for (const on of [false, true]) test(`${name} [rewards-79 ${on ? 'on' : 'off'}]`, () => withFlagsAsync({ HOLOCITY_REWARDS_79: on ? '1' : undefined }, async () => body(on ? REWARDS_79 : null)));
}
