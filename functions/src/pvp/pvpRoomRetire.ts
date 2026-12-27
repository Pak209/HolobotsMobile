/**
 * A `battle_rooms` document after one of its two pilots deleted the account. The other pilot keeps the match (who won, the turns,
 * both sides' numbers); nothing in it names the one who left. Used by account/deleteUserAccount.ts.
 *
 * Pure module: no firebase imports, safe to import from tests (functions/scripts/test-pvp-room-retire.mjs).
 */
import { toHolobotKey } from '../lib/mintingEconomy';
import { HOLOBOT_BASE_STATS } from '../lib/progression';

type Data = Record<string, unknown>;
const object = (x: unknown): x is Data => !!x && typeof x === 'object' && !Array.isArray(x);
/** Rooms are client-authored: only a real Holobot's name is kept, any other text is dropped. */
const botName = (x: unknown) => (typeof x === 'string' && Object.hasOwn(HOLOBOT_BASE_STATS, toHolobotKey(x).toUpperCase()) ? x : '');
const numbersOf = (x: Data): Data => Object.fromEntries(Object.entries(x).filter(([key, value]) => typeof value === 'number' && key !== 'lastHeartbeat'));

/** The seat without its pilot: the numbers and the Holobot's name on top of the empty seat the app itself writes (useRealtimeArena
 * emptyPvpFighter). The uid, the username and the moves go; move ids start with the first letters of the uid. */
function emptiedSeat(seat: Data): Data {
  return {
    uid: '', username: '', archetype: 'balanced', isInDefenseMode: false, defenseActive: false, defendedAt: null, armedDefenseTrap: null,
    moveCooldowns: {}, abilityRuntime: { firedCount: 0 }, moves: [], signatureFinisher: { id: 'signature.none', name: '', baseDamage: 0, animationId: '' }, isConnected: false,
    ...numbersOf(seat), holobotName: botName(seat.holobotName),
    ...(object(seat.holobot) ? { holobot: { ...numbersOf(seat.holobot), name: botName(seat.holobot.name) } } : {}),
  };
}

/** Whether a key, a text or a document reference anywhere in `value` still names the account. */
function names(value: unknown, uid: string): boolean {
  if (typeof value === 'string') return value.includes(uid);
  if (Array.isArray(value)) return value.some((entry) => names(entry, uid));
  if (!value || typeof value !== 'object') return false;
  if (typeof (value as Data).path === 'string') return ((value as Data).path as string).includes(uid);
  return Object.entries(value).some(([key, entry]) => key.includes(uid) || names(entry, uid));
}

/** The room to store instead, or null when it must go as a whole: no other pilot is in it, or it names the account elsewhere. */
export function roomWithoutPilot(room: Data, uid: string): Data | null {
  const players = object(room.players) ? { ...room.players } : {}, teams = object(room.teams) ? { ...room.teams } : undefined;
  let otherPilot = false;
  for (const role of ['p1', 'p2']) {
    const seat = players[role];
    if (!object(seat)) continue;
    if (seat.uid !== uid) { otherPilot ||= typeof seat.uid === 'string' && seat.uid !== ''; continue; }
    players[role] = emptiedSeat(seat);
    const side = teams?.[role];
    if (teams && object(side)) teams[role] = { ...numbersOf(side), members: (Array.isArray(side.members) ? side.members : []).filter(object).map(emptiedSeat) };
  }
  if (!otherPilot) return null;
  const kept: Data = { ...room, players, ...(teams ? { teams } : {}), status: room.status === 'completed' ? 'completed' : 'abandoned' };
  // Texts and actions name the pilots; the match is over, so nobody needs them.
  for (const key of ['battleLog', 'actionHistory']) if (key in kept) kept[key] = [];
  for (const key of ['lastAction', 'p1Action', 'p2Action']) if (key in kept) kept[key] = null;
  return names(kept, uid) ? null : kept;
}
