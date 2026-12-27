// What a pilot typed as a name is filtered before other pilots see it (leaderboard, city presence, invites, daily PvP).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const N = require('../lib/lib/leaderboardProjection.js');
const P = require('../lib/lib/pvpDaily.js');

test('a blocked word hides the whole name, also when it is dressed up', () => {
  for (const name of ['Shit Pilot', 'sh1t', 'F.U.C.K', 'fuuuck you', 'B!tch', 'Nazí', 'xx-porn-xx', 'cunts']) {
    assert.equal(N.publicPilotName(name, 'uid-1'), 'Unnamed pilot', name);
    assert.match(P.callsignOf('uid-1', name), /^Pilot \d{4}$/, name);
  }
});
test('ordinary names stay as typed', () => {
  for (const name of ['Scunthorpe', 'Grape Ape', 'Nazir', 'Kes 1337', 'Shitake Mushroom', 'Rin', 'A B', 'ロボ'])
    assert.deepEqual([N.publicPilotName(name, 'uid-1'), P.callsignOf('uid-1', name)], [name, name]);
});
