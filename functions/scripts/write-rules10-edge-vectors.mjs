// Writes the duel-rules-10 edge vectors fixtures/duel-rules-10/w*.json (after npm run build): short fights, each about one edge of the
// rules, in the format of the whole fights v*.json. Two equal ACEs on neutral rows; `set` says what differs. A run is [count, guard,
// press]; {press, step} / {deploy} name the rest. The digests come from this core; what each fight is about is asserted by hand in
// scripts/test-rules10-edges.mjs. Run once; after a release never to "fix" a failing test.
import { writeFileSync } from 'node:fs';
import { readVector, replayVector } from './lib/rules10-vectors.mjs';
import { EDGES, edgeVector } from './lib/rules10-edges.mjs';

for (const e of EDGES) {
  const v = edgeVector(e);
  v.expect = replayVector(v).out;
  writeFileSync(new URL(`./fixtures/duel-rules-10/${v.name}.json`, import.meta.url), JSON.stringify(v));
  console.log(v.name, v.expect.endTick, v.expect.winner, v.expect.koBy || v.expect.reason, readVector(`${v.name}.json`).expect.digest.slice(0, 12));
}
