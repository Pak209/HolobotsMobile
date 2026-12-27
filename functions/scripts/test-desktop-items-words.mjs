// The item texts a player reads: what the item does, with the numbers the rules use, and no word from the workshop floor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { itemSnapshot } = require('../lib/lib/desktopItems.js');
const { HEALING_ITEMS } = require('../lib/lib/repairItems.js');
const { EXP_BOOSTER_DURATION_MS } = require('../lib/lib/mintingEconomy.js');

test('every item has a short sentence without developer words', () => {
  const { items } = itemSnapshot({ holosTokens: 0 }, null, 0);
  assert.ok(items.length > 15);
  for (const item of items) {
    assert.match(item.description, /^[A-Z].+\.$/, item.listingId);
    assert.ok(item.description.length <= 120, item.listingId);
    assert.doesNotMatch(item.description, /\b(host|hosts|account|overlay|connected|source|server|client|grants?)\b|host-owned/i, item.listingId);
  }
});

test('the numbers are those of the rules', () => {
  const text = Object.fromEntries(itemSnapshot({ holosTokens: 0 }, null, 0).items.map((i) => [i.listingId, i.description]));
  for (const { id, fraction } of HEALING_ITEMS) assert.ok(fraction === 1 ? text[id].startsWith('Fully restores') : text[id].includes(`${fraction * 100}%`), id);
  assert.ok(text['item.exp_booster'].includes(`${EXP_BOOSTER_DURATION_MS / 3_600_000} hours`));
});
