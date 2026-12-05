// DECISIONS #48 wardrobe-3 domain tests: BoZo manifest → generated catalog, recipe rules, purchase / equip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const W = require('../lib/lib/wardrobe.js');
const C = require('../lib/lib/wardrobeCatalog.js');
const E = require('../lib/lib/economy.js');
const MANIFEST = JSON.parse(readFileSync(new URL('../src/lib/data/bozoWardrobeManifest.json', import.meta.url), 'utf8'));
const ITEMS = C.WARDROBE_ITEMS;
const byPart = p => ITEMS.find(i => i.bozoPart === p);
const id = p => byPart(p).itemId;
const base = () => structuredClone(W.defaultRecipe());
const equipCmd = (recipe, requestId = 'e1', loadout = 'city') => W.validateWardrobeCommand({ schemaVersion: 'wardrobe-3', operation: 'equip', requestId, loadout, recipe });
const cityOf = st => W.loadoutRecipes(st).city;
const buyCmd = (itemId, requestId = 'b1') => W.validateWardrobeCommand({ schemaVersion: 'wardrobe-3', operation: 'purchase', requestId, itemId });
const fresh = () => W.readWardrobeState(undefined);
const invalid = (fn, msg) => assert.throws(fn, e => e.code === 'invalid_request', msg);
const valid = (r, msg) => assert.doesNotThrow(() => W.validateRecipe(r), msg);
/** Hiders are DERIVED from the manifest's hides field, never hard-coded. */
const HIDERS = MANIFEST.filter(e => e.hides.length > 0).map(e => e.bozoPart);

test('manifest: 120 entries, per-type counts, shape, verbatim vendor spellings, unique lower-case ids', () => {
  assert.equal(MANIFEST.length, 120);
  const counts = {}; for (const e of MANIFEST) counts[e.type] = (counts[e.type] || 0) + 1;
  assert.deepEqual(counts, { Bottom: 16, Feet: 13, Gloves: 8, HairBack: 19, HairFront: 11, Hat: 9, HeadAcc: 4, Leggings: 1, LowerFace: 3, Neck: 1, Socks: 6, Top: 24, UpperFace: 5 });
  for (const s of C.WARDROBE_SLOTS) assert.equal(counts[s.type], s.expectedCount, s.type);
  for (const e of MANIFEST) {
    assert.deepEqual(Object.keys(e).sort(), ['bozoPart', 'colorChannels', 'hides', 'incompatible', 'type']);
    assert.ok(Number.isSafeInteger(e.colorChannels) && e.colorChannels >= 0); assert.deepEqual(e.incompatible, []);
  }
  for (const quirk of ['Hairback_ShinryuCut', 'HairBack_LongStreight', 'HairBack_SweaptDreads', 'HeadAcc_AlienAttena', 'Feet_TobiSandles', 'Top_ComfyCartagan'])
    assert.ok(MANIFEST.some(e => e.bozoPart === quirk), quirk);
  assert.equal(new Set(MANIFEST.map(e => e.bozoPart.toLowerCase())).size, 120);
  assert.deepEqual(HIDERS.sort(), ['Top_Overall', 'Top_SimpleKimono', 'Top_SmartDress', 'Top_Sundress']);
  for (const p of HIDERS) assert.deepEqual(MANIFEST.find(e => e.bozoPart === p).hides, ['Bottom']);
});

test('generated catalog: itemId = lower-cased bozoPart, bozoPart verbatim, slot from type, colorChannels and hides carried over', () => {
  assert.equal(ITEMS.length, 120); assert.equal(C.WARDROBE_CATALOG_IS_PLACEHOLDER, false);
  MANIFEST.forEach((e, k) => {
    const i = ITEMS[k];
    assert.equal(i.itemId, e.bozoPart.toLowerCase()); assert.equal(i.bozoPart, e.bozoPart); assert.equal(i.type, e.type);
    assert.equal(i.slot, C.WARDROBE_SLOTS.find(s => s.type === e.type).slot); assert.equal(i.colorChannels, e.colorChannels);
    assert.deepEqual(i.hidesSlots, e.hides.map(t => C.WARDROBE_SLOTS.find(s => s.type === t).slot));
  });
  assert.equal(id('Hairback_ShinryuCut'), 'hairback_shinryucut'); assert.equal(id('Top_HardJacket'), 'top_hardjacket');
  assert.equal(byPart('Top_HardJacket').displayName, 'Hard Jacket');
  assert.deepEqual(C.WARDROBE_SLOTS.map(s => [s.slot, s.required]), [['hairFront', true], ['hairBack', true], ['top', true], ['bottom', true], ['feet', true], ['gloves', false], ['hat', false], ['headAcc', false], ['upperFace', false], ['lowerFace', false], ['neck', false], ['leggings', false], ['socks', false]]);
});

test('producer split: exact starter set; sold priced by MARKETPLACE_PART_PRICES[rarity]; epic / rare buckets; the lens is standalone rare glasses (Unity, 2026-10-04)', () => {
  const starters = ITEMS.filter(i => i.starter).map(i => i.bozoPart).sort();
  const expected = [...MANIFEST.filter(e => e.type === 'HairFront' || e.type === 'HairBack').map(e => e.bozoPart),
    'Top_Tshirt', 'Top_SimpleHoodie', 'Top_TankTop', 'Bottom_SimpleShorts', 'Bottom_SkinnyJeans', 'Bottom_BaggyPants', 'Feet_SimpleSneakers', 'Feet_AthleticMidTop', 'Socks_BasicSocks'].sort();
  assert.deepEqual(starters, expected); assert.equal(starters.length, 39);
  for (const i of ITEMS.filter(i => i.starter)) { assert.equal(i.price, 0); assert.equal(i.sellable, false); assert.equal(i.rarity, 'starter'); assert.equal(i.vendorId, ''); }
  const sold = ITEMS.filter(i => i.sellable);
  assert.equal(sold.length, 81);
  for (const i of sold) { assert.equal(i.price, E.MARKETPLACE_PART_PRICES[i.rarity], i.bozoPart); assert.equal(i.vendorId, 'boutique'); }
  const ofRarity = r => sold.filter(i => i.rarity === r).map(i => i.bozoPart).sort();
  assert.deepEqual(ofRarity('epic'), ['Bottom_BasicHakma', 'HeadAcc_AlienAttena', 'HeadAcc_DevilHorns', 'HeadAcc_FlufflessKittyEars', 'HeadAcc_KittyEars', 'Top_FullSuit', 'Top_Nagagi', 'Top_SimpleKimono', 'Top_SmartDress']);
  const rare = ofRarity('rare');
  for (const p of ['Top_HardJacket', 'Top_SchoolBoyJacket', 'Feet_WorkBoots', 'UpperFace_RoundGlasses', 'UpperFace_SimpleGlasses', 'UpperFace_SimpleHalfMoon']) assert.ok(rare.includes(p), p);
  for (const i of ITEMS.filter(i => i.type === 'Hat' || i.type === 'Gloves')) assert.equal(i.rarity, 'rare', i.bozoPart);
  assert.equal(rare.length, 24); // 2 jackets + 1 boots + 8 gloves + 9 hats + 4 glasses (incl. RoundGlassesLens)
  assert.equal(ofRarity('common').length, 48);
  const lens = byPart('UpperFace_RoundGlassesLens');
  assert.deepEqual([lens.sellable, lens.equippable, lens.rarity, lens.price, lens.vendorId], [true, true, 'rare', 750, 'boutique'], 'standalone glasses variant');
  assert.deepEqual(C.PART_OVERRIDES, {}, 'no overrides left');
  assert.ok(ITEMS.every(i => i.equippable), 'every catalog item is equippable');
});

test('generator rejects a bad manifest or decisions that no longer match it (fails the build, never ships an unknown id)', () => {
  const m = () => structuredClone(MANIFEST);
  const throws = (mm, re) => assert.throws(() => C.buildWardrobeItems(mm), re);
  throws([...m(), { bozoPart: 'Cape_Hero', type: 'Cape', hides: [], incompatible: [], colorChannels: 1 }], /unknown type Cape/);
  throws([...m(), { ...MANIFEST[0], bozoPart: MANIFEST[0].bozoPart.toUpperCase() }], /collide/);
  throws(m().map(e => e.bozoPart === 'Top_Tshirt' ? { ...e, bozoPart: 'Top_TShirtRenamed' } : e), /unknown part Top_Tshirt/);
  throws(m().map(e => e.bozoPart === 'Top_Overall' ? { ...e, hides: ['Skirt'] } : e), /unknown type Skirt/);
  throws(m().map(e => e.bozoPart === 'Top_Overall' ? { ...e, hides: ['Top'] } : e), /hides its own slot/);
  throws(m().map(e => e.bozoPart === 'Neck_RibbonBow' ? { ...e, colorChannels: -1 } : e), /colorChannels/);
  throws(m().filter(e => e.type !== 'Feet' || e.bozoPart === 'Feet_WorkBoots'), /unknown part Feet_SimpleSneakers/);
  // hides / incompatible are generalised: a new hider in a new pack audit works without code changes.
  const gen = C.buildWardrobeItems(m().map(e => e.bozoPart === 'Hat_SunHat' ? { ...e, hides: ['HairFront'], incompatible: ['HeadAcc'] } : e));
  assert.deepEqual(gen.find(i => i.bozoPart === 'Hat_SunHat').hidesSlots, ['hairFront']);
  assert.deepEqual(gen.find(i => i.bozoPart === 'Hat_SunHat').incompatibleSlots, ['headAcc']);
});

test('shape tables: exactly one face list per head option; body/face keys disjoint and bare (fails the build otherwise)', () => {
  const body = C.BODY_SHAPE_KEYS, byHead = C.FACE_SHAPES_BY_HEAD;
  assert.doesNotThrow(() => C.validateShapeTables(C.FACE_LAYERS, body, byHead));
  const { Head_Stern, ...missingHead } = byHead;
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS, body, missingHead), /exactly the head options/);
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS, body, { ...byHead, Head_Robot: ['Visor'] }), /exactly the head options/);
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS, [...body, 'Sharpness'], byHead), /overlap/);
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS, [...body, 'Belly'], byHead), /overlap/);
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS, ['Shape_Belly'], byHead), /no Shape_ prefix/);
  assert.throws(() => C.validateShapeTables(C.FACE_LAYERS.filter(l => l.layer !== 'head'), body, byHead), /no head face layer/);
});

test('hide rule, both directions, for every manifest hider: bottom MUST be null under it; otherwise bottom is required', () => {
  assert.ok(HIDERS.length >= 1);
  for (const p of HIDERS) {
    const hidden = base(); hidden.parts.top = id(p); hidden.parts.bottom = null;
    valid(hidden, `${p} with no bottom`);
    const clash = base(); clash.parts.top = id(p);
    invalid(() => W.validateRecipe(clash), `${p} with a bottom`);
    const omitted = base(); omitted.parts.top = id(p); delete omitted.parts.bottom;
    assert.equal(W.validateRecipe(omitted).parts.bottom, null, `${p}, bottom omitted → null`);
    const tinted = structuredClone(hidden); tinted.colors = { bottom: ['#FFFFFF'] };
    invalid(() => W.validateRecipe(tinted), `${p}: no colours for a hidden slot`);
  }
  for (const i of ITEMS.filter(i => i.slot === 'top' && i.hidesSlots.length === 0)) {
    const r = base(); r.parts.top = i.itemId; r.parts.bottom = null;
    invalid(() => W.validateRecipe(r), `${i.bozoPart} needs a bottom`);
    r.parts.bottom = id('Bottom_SkinnyJeans'); valid(r, `${i.bozoPart} with a bottom`);
  }
  // `incompatible` is [] for every entry in this pack, so exercise the rule on a live item (restored after).
  assert.ok(MANIFEST.every(e => e.incompatible.length === 0), 'pack audit: no incompatibilities yet');
  const fedora = W.validateRecipe({ ...base(), parts: { ...base().parts, hat: id('Hat_Fedora') } });
  const suit = byPart('Top_FullSuit');
  suit.incompatibleSlots.push('hat');
  try {
    invalid(() => W.validateRecipe({ ...fedora, parts: { ...fedora.parts, top: suit.itemId } }), 'incompatible slot must be empty');
    valid({ ...fedora, parts: { ...fedora.parts, top: suit.itemId, hat: null } }, 'incompatible slot empty');
  } finally { suit.incompatibleSlots.pop(); }
  for (const slot of ['hairFront', 'hairBack', 'top', 'feet']) { const r = base(); r.parts[slot] = null; invalid(() => W.validateRecipe(r), `${slot} required`); }
});

test('faceLayers: required layers present, optional may be null, values from each layer\'s whitelist (exact vendor spelling)', () => {
  const d = W.defaultRecipe();
  for (const l of C.FACE_LAYERS) assert.equal(d.faceLayers[l.layer], C.DEFAULT_FACE_LAYERS[l.layer]);
  assert.deepEqual(C.FACE_LAYERS.filter(l => l.required).map(l => l.layer), ['head', 'body', 'eyes', 'pupil', 'eyeBrows', 'eyeLashes', 'teeth', 'underLower'], 'underUpper optional: Default_Boy has none');
  assert.equal(W.validateRecipe({ ...base(), faceLayers: { ...base().faceLayers, underUpper: null } }).faceLayers.underUpper, null);
  assert.equal(W.validateRecipe({ ...base(), faceLayers: { ...base().faceLayers, underUpper: 'UnderUpper_SimpleBra' } }).faceLayers.underUpper, 'UnderUpper_SimpleBra');
  const r = base(); Object.assign(r.faceLayers, { faceDetails: 'FaceDetail_Freakles', underLower: 'Underlower_ShortSpats', bodyType: 'BodyType_StylizedStrongBody', makeUpLips: 'MakeUpLips_SimpleLipstick' });
  assert.equal(W.validateRecipe(r).faceLayers.faceDetails, 'FaceDetail_Freakles');
  for (const [layer, v] of [['head', null], ['underLower', null], ['faceDetails', 'FaceDetail_Freckles'], ['underLower', 'UnderLower_ShortSpats'], ['pupil', 'pupil_round'], ['eyes', 'Pupil_Round'], ['head', 7]])
    invalid(() => W.validateRecipe({ ...base(), faceLayers: { ...base().faceLayers, [layer]: v } }), `${layer}=${v}`);
  invalid(() => W.validateRecipe({ ...base(), faceLayers: { ...base().faceLayers, horns: 'HeadAcc_DevilHorns' } }), 'unknown layer');
  invalid(() => { const x = base(); delete x.faceLayers.teeth; return W.validateRecipe(x); }, 'missing required layer');
  invalid(() => W.validateRecipe({ ...base(), faceLayers: [] }));
});

test('colours: per-slot arrays capped at the equipped item\'s colorChannels; global skin/hair/eyes strict; canonical output', () => {
  const r = base(); r.parts.top = id('Top_FullSuit'); r.parts.gloves = id('Gloves_ArmWarmers');
  const six = Array.from({ length: 6 }, (_, k) => `#00000${k}`), nine = Array.from({ length: 9 }, () => '#abcdef');
  r.colors = { gloves: nine, top: six, eyes: '#00ff00', skin: '#c08060', bottom: [] };
  const out = W.validateRecipe(r);
  assert.deepEqual(Object.keys(out.colors), ['skin', 'eyes', 'top', 'gloves'], 'channels then slots; empty arrays dropped');
  assert.equal(out.colors.gloves[0], '#ABCDEF'); assert.equal(out.colors.skin, '#C08060');
  invalid(() => W.validateRecipe({ ...r, colors: { top: [...six, '#000006'] } }), 'one beyond Top_FullSuit\'s 6');
  invalid(() => W.validateRecipe({ ...base(), colors: { hairFront: ['#111111', '#222222'] } }), 'HairFront has 1 channel');
  valid({ ...base(), colors: { hairFront: ['#111111'] } });
  invalid(() => W.validateRecipe({ ...base(), colors: { hat: ['#111111'] } }), 'no hat equipped → nothing to tint');
  for (const bad of [{ top: '#111111' }, { top: ['#11111'] }, { top: [null] }, { skin: ['#111111'] }, { skin: '#GGGGGG' }, { primary: '#111111' }, { glow: ['#111111'] }])
    invalid(() => W.validateRecipe({ ...base(), colors: bad }), JSON.stringify(bad));
  for (const i of ITEMS.filter(i => i.equippable)) assert.ok(i.colorChannels >= 0);
});

test('equip: starter-only with zero Holos OK; unowned → not_owned; wrong slot / unknown / non-equippable / unknown keys / bad shapes / oversize → invalid_request', () => {
  const r = base(); Object.assign(r.parts, { hairFront: id('HairFront_HimeCut'), hairBack: id('Hairback_ShinryuCut'), top: id('Top_TankTop'), socks: id('Socks_BasicSocks') });
  r.shapes = { Roundness: 100, Belly: 0, Muscle: 37.5, EarsElf: 12 }; // EarsElf: not on Head_AnimeYoung, still accepted (union)
  const out = W.applyEquip({ holosTokens: 0 }, fresh(), equipCmd(r));
  assert.equal(out.reply.holosTokens, 0); assert.equal(out.reply.purchased, null); assert.equal(cityOf(out.state).parts.hairBack, 'hairback_shinryucut');
  assert.deepEqual(cityOf(out.state).shapes, { Belly: 0, Muscle: 37.5, EarsElf: 12, Roundness: 100 }, 'canonical order: body keys, then face keys');
  const withPart = (slot, v) => { const x = base(); x.parts[slot] = v; return x; };
  assert.throws(() => W.applyEquip({ holosTokens: 9999 }, fresh(), equipCmd(withPart('hat', id('Hat_Fedora')))), e => e.code === 'not_owned');
  assert.throws(() => W.applyEquip({}, fresh(), equipCmd(Object.assign(base(), { parts: { ...base().parts, top: id('Top_Overall'), bottom: null } }))), e => e.code === 'not_owned');
  assert.equal(W.applyEquip({}, { ...fresh(), entitlements: [id('Hat_Fedora')] }, equipCmd(withPart('hat', id('Hat_Fedora')))).state.loadouts.city.parts.hat, 'hat_fedora');
  // No item is non-equippable today (PART_OVERRIDES is empty); exercise the guard on a live item, restored after.
  const lensItem = byPart('UpperFace_RoundGlassesLens'); lensItem.equippable = false;
  try { invalid(() => equipCmd(withPart('upperFace', id('UpperFace_RoundGlassesLens'))), 'a non-equippable item is rejected'); } finally { lensItem.equippable = true; }
  assert.equal(W.applyEquip({}, { ...fresh(), entitlements: [id('UpperFace_RoundGlassesLens')] }, equipCmd(withPart('upperFace', id('UpperFace_RoundGlassesLens')))).state.loadouts.city.parts.upperFace, 'upperface_roundglasseslens', 'the lens is wearable when owned');
  invalid(() => equipCmd(withPart('hat', id('Top_Tshirt'))), 'wrong slot');
  invalid(() => equipCmd(withPart('hat', 'Hat_Fedora')), 'ids are lower-case; the bozoPart is not an id');
  invalid(() => equipCmd(withPart('hat', 'hat_sombrero')), 'unknown id');
  invalid(() => equipCmd(withPart('cape', 'hat_fedora')), 'unknown slot');
  invalid(() => equipCmd({ ...base(), baseBody: 'Body_BasicBody' }), 'wardrobe-2 keys are unknown in wardrobe-3');
  invalid(() => equipCmd({ ...base(), schemaVersion: 'wardrobe-2' }));
  for (const v of [100.0001, -0.0001, -1, 101, NaN, Infinity, -Infinity, '50', null, [50]]) invalid(() => equipCmd({ ...base(), shapes: { Weight: v } }), `shape ${v}`);
  for (const k of ['height', 'legLength', 'Shape_Weight', 'weight', 'Tail']) invalid(() => equipCmd({ ...base(), shapes: { [k]: 10 } }), `unknown shape key ${k}`);
  for (const v of [[10], 5, null, true, '', 'Weight']) invalid(() => equipCmd({ ...base(), shapes: v }), `shapes must be an object: ${JSON.stringify(v)}`);
  invalid(() => equipCmd({ ...base(), sliders: { height: 0.5 } }), 'wardrobe-3 drafts\' sliders key is gone');
  for (const v of [0, 100, 0.5, 99.999]) assert.equal(W.validateRecipe({ ...base(), shapes: { Chest: v } }).shapes.Chest, v, `edge ${v}`);
  invalid(() => equipCmd({ ...base(), colors: { hair: '#111111' }, pad: 'x'.repeat(5000) }), 'oversize');
});

test('largest possible valid recipe stays under the 4 KB cap (the cap is defense-in-depth)', () => {
  const big = base();
  for (const l of C.FACE_LAYERS) big.faceLayers[l.layer] = [...l.options].sort((a, b) => b.length - a.length)[0];
  for (const s of C.WARDROBE_SLOTS) {
    const pool = ITEMS.filter(i => i.slot === s.slot && i.equippable && i.hidesSlots.length === 0);
    big.parts[s.slot] = pool.sort((a, b) => b.itemId.length - a.itemId.length)[0].itemId;
  }
  big.shapes = Object.fromEntries(C.SHAPE_KEYS.map(k => [k, 99.12345678901234]));
  big.colors = { ...Object.fromEntries(C.GLOBAL_COLOR_CHANNELS.map(c => [c, '#ABCDEF'])), ...Object.fromEntries(C.WARDROBE_SLOTS.map(s => [s.slot, Array(ITEMS.find(i => i.itemId === big.parts[s.slot]).colorChannels).fill('#ABCDEF')])) };
  const bytes = Buffer.byteLength(JSON.stringify(big));
  assert.ok(bytes < C.MAX_RECIPE_BYTES, `${bytes} bytes`); assert.doesNotThrow(() => W.validateRecipe(big));
});

test('purchase: price from the economy table; already_owned and not_enough_holos write nothing; starters are not for sale; the lens is', () => {
  const suit = byPart('Top_FullSuit');
  const out = W.applyPurchase({ holosTokens: 2000.5 }, fresh(), buyCmd(suit.itemId));
  assert.equal(out.holosAfter, 500.5); assert.deepEqual(out.state.entitlements, ['top_fullsuit']); assert.deepEqual(out.reply.purchased, { itemId: 'top_fullsuit', price: 1500 });
  assert.throws(() => W.applyPurchase({ holosTokens: 1499 }, fresh(), buyCmd(suit.itemId)), e => e.code === 'not_enough_holos');
  assert.throws(() => W.applyPurchase({ holosTokens: 0 }, out.state, buyCmd(suit.itemId, 'b2')), e => e.code === 'already_owned');
  assert.equal(W.applyPurchase({ holosTokens: 750 }, fresh(), buyCmd(id('UpperFace_RoundGlassesLens'))).reply.purchased.price, 750);
  for (const v of [id('Top_Tshirt'), id('HairFront_Messy'), 'Top_FullSuit', 'nope']) invalid(() => buyCmd(v), `not for sale: ${v}`);
  for (const h of [NaN, -1, '300', null]) assert.throws(() => W.applyPurchase({ holosTokens: h }, fresh(), buyCmd(suit.itemId)), e => e.code === 'unavailable');
});

test('no reset trap: absent = nothing owned; malformed / wardrobe-2 / bad entitlements fail closed; retired ids kept', () => {
  assert.deepEqual(W.readWardrobeState(undefined), { schemaVersion: 'wardrobe-3', entitlements: [], identity: null, loadouts: { city: null, field: null } });
  const doc = (extra = {}) => ({ schemaVersion: 'wardrobe-3', entitlements: [], identity: null, loadouts: { city: null, field: null }, ...extra });
  const ident = { faceLayers: {}, shapes: {}, colors: {} }, outfit = { parts: {}, colors: {} };
  for (const bad of [null, {}, [], { schemaVersion: 'wardrobe-2', entitlements: [], recipe: null }, doc({ entitlements: 'x' }), doc({ entitlements: [1] }), doc({ entitlements: ['a', 'a'] }),
    { schemaVersion: 'wardrobe-3', entitlements: [], recipe: null }, // the single-recipe wardrobe-3 draft shape: no loadouts → fails closed
    doc({ loadouts: undefined }), doc({ loadouts: { city: null } }), doc({ loadouts: { city: null, field: null, arena: null } }), doc({ loadouts: { city: 'x', field: null } }),
    doc({ loadouts: { city: { parts: {} }, field: null }, identity: ident }), doc({ identity: 'x' }), doc({ identity: { faceLayers: {} } }),
    doc({ loadouts: { city: outfit, field: null } }) /* outfit saved without identity */])
    assert.throws(() => W.readWardrobeState(bad), e => e.code === 'unavailable', JSON.stringify(bad));
  assert.deepEqual(W.readWardrobeState(doc({ identity: ident, loadouts: { city: null, field: outfit } })).loadouts.field, outfit, 'field saved alone is fine');
  assert.throws(() => W.readWardrobeState(doc({ schemaVersion: 'wardrobe-2' })), e => e.code === 'unavailable', 'a wardrobe-3-shaped doc with another schemaVersion fails closed');
  const kept = W.readWardrobeState(doc({ entitlements: ['top_retired'] }));
  assert.deepEqual(W.applyPurchase({ holosTokens: 300 }, kept, buyCmd(id('Neck_RibbonBow'))).state.entitlements, ['neck_ribbonbow', 'top_retired']);
});

test('fingerprints: equivalent recipes share one (key order, hex case, omitted optional slots/layers); any change alters it', () => {
  const a = base(); a.shapes = { Weight: 50, Sharpness: 25 }; a.colors = { hair: '#abcdef', top: ['#010203'] };
  const b = base(); b.shapes = { Sharpness: 25, Weight: 50 }; b.colors = { top: ['#010203'], hair: '#ABCDEF' }; delete b.parts.gloves; delete b.faceLayers.makeUpEyes;
  assert.equal(W.commandFingerprint(equipCmd(a)), W.commandFingerprint(equipCmd(b, 'x')));
  const c = structuredClone(a); c.faceLayers.pupil = 'Pupil_StarPupil';
  assert.notEqual(W.commandFingerprint(equipCmd(a)), W.commandFingerprint(equipCmd(c)));
  assert.notEqual(W.commandFingerprint(buyCmd(id('Hat_Fedora'))), W.commandFingerprint(buyCmd(id('Hat_Beanie'))));
  assert.notEqual(W.commandFingerprint(equipCmd(a, 'e1', 'city')), W.commandFingerprint(equipCmd(a, 'e1', 'field')), 'same recipe, other loadout → other fingerprint');
  for (const raw of [{ operation: 'status' }, { schemaVersion: 'wardrobe-2', operation: 'status' }, { schemaVersion: 'wardrobe-3', operation: 'purchase', itemId: 'hat_fedora' }])
    invalid(() => W.validateWardrobeCommand(raw));
});

test('status view: slots, face-layer whitelists, shapes, colour rules and all 120 items (so Unity hard-codes none)', () => {
  const s = W.wardrobeStatus({ holosTokens: 10 }, { ...W.readWardrobeState(undefined), entitlements: ['hat_fedora'] });
  assert.equal(s.schemaVersion, 'wardrobe-3'); assert.deepEqual(s.saved, { city: false, field: false }); assert.deepEqual(s.loadouts, { city: W.defaultRecipe(), field: W.defaultRecipe() });
  assert.deepEqual(s.catalog.slots.map(x => x.slot), C.WARDROBE_SLOTS.map(x => x.slot)); assert.equal(s.catalog.faceLayers.length, 16);
  assert.deepEqual(s.catalog.colors.globalChannels, ['skin', 'hair', 'eyes']); assert.equal(s.catalog.items.length, 120); assert.equal(s.catalog.placeholder, false);
  const fedora = s.catalog.items.find(i => i.itemId === 'hat_fedora'); assert.equal(fedora.owned, true); assert.equal(fedora.usable, true); assert.equal(fedora.bozoPart, 'Hat_Fedora');
  const lens = s.catalog.items.find(i => i.itemId === 'upperface_roundglasseslens'); assert.equal(lens.usable, false, 'not owned'); assert.equal(lens.sellable, true);
  assert.ok(s.catalog.items.filter(i => i.starter).every(i => i.usable && !i.owned));
  assert.deepEqual(s.catalog.items.find(i => i.bozoPart === 'Top_Overall').hidesSlots, ['bottom']);
  assert.deepEqual(s.catalog.shapes, {
    blendshapePrefix: 'Shape_', min: 0, max: 100, default: 0,
    body: ['Belly', 'BodyType', 'ButtSize', 'Chest', 'Curvy', 'Muscle', 'NeckThickness', 'WaistSize', 'Weight'],
    face: [...HEAD_V2, 'EarLength', 'EyeRoundness', 'Maturity', 'MouthWidth', 'Roundness'],
    faceByHead: { Head_BasicHead: HEAD_V2, Head_SharpHead: HEAD_V2, Head_Stern: HEAD_V2, Head_YoungSharpHead: HEAD_V2,
      Head_AnimeYoung: ['EarLength', 'EyeRoundness', 'Maturity', 'MouthWidth', 'Roundness', 'Sharpness'] },
  });
  assert.equal(s.catalog.shapes.face.length, 23, '18 Head_V2 + 6 AnimeYoung, Sharpness shared');
  assert.deepEqual(Object.keys(s.catalog.shapes.faceByHead).sort(), [...C.FACE_LAYERS.find(l => l.layer === 'head').options].sort(), 'every head option has its face shapes');
  assert.equal('sliders' in s.catalog, false);
});

const HEAD_V2 = ['EarAngle', 'EarsElf', 'EyeLidHeight', 'EyesOuterCornersHigh', 'EyesOuterCornersLow', 'EyesSquare', 'IrisSize', 'LowerBrows', 'MouthThin',
  'MouthWide', 'NoseBridgeCurve', 'NoseTiltDown', 'NoseTiltUp', 'NoseWidth', 'RaiseBrows', 'Sharpness', 'Squareness', 'Stern'];

test('loadouts (Pak 2026-10-04): City and Field saved independently; identity shared; unset field reads as city; loadout required', () => {
  const owned = { ...fresh(), entitlements: [id('Top_FullSuit'), id('Hat_Fedora')] };
  // Equip city, then field, independently.
  const city = base(); Object.assign(city.parts, { top: id('Top_Tshirt'), hat: id('Hat_Fedora') }); city.colors = { skin: '#c08060', top: ['#112233'] }; city.shapes = { Weight: 30 };
  const s1 = W.applyEquip({}, owned, equipCmd(city, 'c1', 'city'));
  assert.deepEqual(s1.reply.saved, { city: true, field: false });
  assert.deepEqual(s1.reply.loadouts.field, s1.reply.loadouts.city, 'unset field reads back as a copy of city');
  assert.equal(s1.state.loadouts.field, null, 'the read wrote nothing for field');
  const field = base(); Object.assign(field.parts, { top: id('Top_FullSuit'), hat: id('Hat_Fedora') }); field.colors = { skin: '#c08060', top: ['#FF0000', '#00FF00'] }; field.shapes = { Weight: 30 };
  const s2 = W.applyEquip({}, s1.state, equipCmd(field, 'f1', 'field'));
  assert.deepEqual(s2.reply.saved, { city: true, field: true });
  assert.equal(s2.reply.loadouts.city.parts.top, 'top_tshirt'); assert.deepEqual(s2.reply.loadouts.city.colors, { skin: '#C08060', top: ['#112233'] });
  assert.equal(s2.reply.loadouts.field.parts.top, 'top_fullsuit'); assert.deepEqual(s2.reply.loadouts.field.colors, { skin: '#C08060', top: ['#FF0000', '#00FF00'] });
  // An owned item can be worn in either loadout (hat_fedora in both).
  assert.equal(s2.reply.loadouts.city.parts.hat, 'hat_fedora'); assert.equal(s2.reply.loadouts.field.parts.hat, 'hat_fedora');
  // Re-equipping city leaves field's outfit alone.
  const city2 = structuredClone(city); city2.parts.hat = null; city2.colors = { skin: '#c08060' };
  const s3 = W.applyEquip({}, s2.state, equipCmd(city2, 'c2', 'city'));
  assert.equal(s3.reply.loadouts.city.parts.hat, null); assert.equal(s3.reply.loadouts.field.parts.hat, 'hat_fedora'); assert.equal(s3.reply.loadouts.field.parts.top, 'top_fullsuit');
  // Identity (face layers, shapes, global colours) is shared: saving either loadout updates both.
  const field2 = structuredClone(field); field2.shapes = { Weight: 90, Roundness: 10 }; field2.faceLayers.head = 'Head_Stern'; field2.colors = { skin: '#000001', hair: '#ABCDEF', top: ['#FF0000'] };
  const s4 = W.applyEquip({}, s3.state, equipCmd(field2, 'f2', 'field'));
  for (const l of ['city', 'field']) {
    assert.deepEqual(s4.reply.loadouts[l].shapes, { Weight: 90, Roundness: 10 }, l);
    assert.equal(s4.reply.loadouts[l].faceLayers.head, 'Head_Stern', l);
    assert.equal(s4.reply.loadouts[l].colors.skin, '#000001', l); assert.equal(s4.reply.loadouts[l].colors.hair, '#ABCDEF', l);
  }
  assert.equal('top' in s4.reply.loadouts.city.colors, false, "city's per-slot colours stay city's"); assert.deepEqual(s4.reply.loadouts.field.colors.top, ['#FF0000']);
  // Every composed loadout is itself a valid canonical recipe.
  for (const l of ['city', 'field']) assert.deepEqual(W.validateRecipe(s4.reply.loadouts[l]), s4.reply.loadouts[l], l);
  // Field saved first: city reads as the default outfit with the shared identity.
  const fOnly = W.applyEquip({}, owned, equipCmd(field2, 'f3', 'field')).reply;
  assert.deepEqual(fOnly.saved, { city: false, field: true }); assert.deepEqual(fOnly.loadouts.city.parts, W.defaultRecipe().parts); assert.equal(fOnly.loadouts.city.faceLayers.head, 'Head_Stern');
  // Field equip validates exactly like city: ownership, hide rule, colour caps.
  const unowned = base(); unowned.parts.top = id('Top_SmartDress'); unowned.parts.bottom = null;
  assert.throws(() => W.applyEquip({}, owned, equipCmd(unowned, 'x', 'field')), e => e.code === 'not_owned');
  invalid(() => equipCmd({ ...base(), parts: { ...base().parts, top: id('Top_Sundress') } }, 'x', 'field'), 'hide rule on field');
  invalid(() => equipCmd({ ...base(), colors: { top: ['#111111', '#222222', '#333333'] } }, 'x', 'field'), 'colour cap on field');
  // loadout is required and must be city | field.
  for (const loadout of [undefined, null, '', 'City', 'arena', 'both', 0, ['city']])
    invalid(() => W.validateWardrobeCommand({ schemaVersion: 'wardrobe-3', operation: 'equip', requestId: 'r', recipe: base(), ...(loadout === undefined ? {} : { loadout }) }), `loadout ${JSON.stringify(loadout)}`);
  // Purchases keep both saved loadouts untouched.
  const bought = W.applyPurchase({ holosTokens: 750 }, s4.state, buyCmd(id('Hat_Beanie'))).state;
  assert.deepEqual(bought.loadouts, s4.state.loadouts); assert.deepEqual(bought.identity, s4.state.identity);
});

test('identity.preset: optional, whitelisted, Zell reserved; shared by both loadouts; part of the fingerprint', () => {
  assert.deepEqual(C.PRESET_OPTIONS, ['Default_Boy', 'Kenji', 'DefaultChan', 'Default_Girl', 'Glover', 'Hana', 'Jackal', 'Jayda']);
  assert.deepEqual(C.RESERVED_PRESETS, ['Zell']);
  assert.throws(() => C.validatePresetTables([...C.PRESET_OPTIONS, 'Zell'], C.RESERVED_PRESETS), /Zell is reserved/);
  assert.throws(() => C.validatePresetTables(['Kenji', 'Kenji'], []), /unique/);
  assert.throws(() => C.validatePresetTables(['Default Boy'], []), /bare names/);
  assert.doesNotThrow(() => C.validatePresetTables(C.PRESET_OPTIONS, C.RESERVED_PRESETS));
  for (const p of C.PRESET_OPTIONS) assert.equal(W.validateRecipe({ ...base(), preset: p }).preset, p);
  assert.equal(W.validateRecipe({ ...base(), preset: null }).preset, null);
  const absent = base(); delete absent.preset; assert.equal(W.validateRecipe(absent).preset, null, 'absent → null');
  for (const p of ['Zell', 'zell', 'kenji', 'Default Boy', '', 'Nobody', 1, true, ['Kenji'], { name: 'Kenji' }]) invalid(() => W.validateRecipe({ ...base(), preset: p }), `preset ${JSON.stringify(p)}`);
  // Fingerprint: absent ≡ null; any preset change alters it.
  assert.equal(W.commandFingerprint(equipCmd(absent)), W.commandFingerprint(equipCmd({ ...base(), preset: null })));
  assert.notEqual(W.commandFingerprint(equipCmd({ ...base(), preset: 'Kenji' })), W.commandFingerprint(equipCmd({ ...base(), preset: 'Hana' })));
  assert.notEqual(W.commandFingerprint(equipCmd({ ...base(), preset: 'Kenji' })), W.commandFingerprint(equipCmd(base())));
  // Stored in identity, returned in every loadout, shared: a field save changes city's preset too.
  const s1 = W.applyEquip({}, fresh(), equipCmd({ ...base(), preset: 'Kenji' }, 'c', 'city'));
  assert.equal(s1.state.identity.preset, 'Kenji'); assert.equal(s1.reply.loadouts.city.preset, 'Kenji'); assert.equal(s1.reply.loadouts.field.preset, 'Kenji');
  const s2 = W.applyEquip({}, s1.state, equipCmd({ ...base(), preset: 'Jayda' }, 'f', 'field'));
  assert.equal(s2.reply.loadouts.city.preset, 'Jayda'); assert.equal(s2.reply.loadouts.field.preset, 'Jayda');
  assert.equal(W.wardrobeStatus({}, fresh()).loadouts.city.preset, 'Default_Boy', 'fresh pilot: the town/creator default preset (Pak 2026-10-03)');
  assert.deepEqual(W.wardrobeStatus({}, fresh()).catalog.presets, { options: C.PRESET_OPTIONS, reserved: ['Zell'], optional: true, default: 'Default_Boy' });
});

test('read-time sanitising: delisted / unowned / non-equippable items repaired against the current catalog; hide rule re-applied; nothing written', () => {
  const ident = W.splitRecipe(base()).identity;
  const stored = (city, field = null, entitlements = []) => W.readWardrobeState({ schemaVersion: 'wardrobe-3', entitlements, identity: ident, loadouts: { city, field } });
  const outfit = (parts, colors = {}) => ({ parts: { ...base().parts, ...parts }, colors });
  const backUnchanged = st => { const r = W.readLoadouts(st); for (const l of ['city', 'field']) { const cmd = equipCmd(r.loadouts[l], 'rt', l); assert.doesNotThrow(() => W.applyEquip({}, st, cmd), `${l} sends back unchanged`); } return r; };
  // Clean outfits are untouched.
  const clean = stored(outfit({ hat: 'hat_fedora' }, { hat: ['#112233'] }), null, ['hat_fedora']);
  assert.deepEqual(W.readLoadouts(clean).sanitized, { city: false, field: false });
  assert.equal(W.readLoadouts(clean).loadouts.city.parts.hat, 'hat_fedora');
  // Delisted item in an OPTIONAL slot → null, its colours dropped; the entitlement itself is kept.
  const delisted = stored(outfit({ hat: 'hat_retired' }, { hat: ['#112233'] }), null, ['hat_retired']);
  let r = backUnchanged(delisted);
  assert.equal(r.loadouts.city.parts.hat, null); assert.equal('hat' in r.loadouts.city.colors, false); assert.deepEqual(r.sanitized, { city: true, field: true }, 'mirrored field copies city');
  assert.deepEqual(delisted.entitlements, ['hat_retired']); assert.equal(delisted.loadouts.city.parts.hat, 'hat_retired', 'state object not mutated');
  // Delisted item in a REQUIRED slot → that slot's first starter (the default outfit's choice).
  r = backUnchanged(stored(outfit({ top: 'top_retired' }, { top: ['#112233'] })));
  assert.equal(r.loadouts.city.parts.top, W.defaultRecipe().parts.top); assert.equal(r.loadouts.city.parts.top, 'top_tshirt'); assert.equal('top' in r.loadouts.city.colors, false);
  // Unowned (e.g. after a support action) → repaired in that loadout only; the other loadout stays clean.
  r = backUnchanged(stored(outfit({ top: 'top_tshirt' }), outfit({ top: 'top_fullsuit', hat: 'hat_fedora' }, { top: ['#FF0000'] }), ['hat_fedora']));
  assert.deepEqual(r.sanitized, { city: false, field: true });
  assert.equal(r.loadouts.field.parts.top, 'top_tshirt'); assert.equal(r.loadouts.field.parts.hat, 'hat_fedora'); assert.equal('top' in r.loadouts.field.colors, false);
  assert.equal(r.loadouts.city.parts.top, 'top_tshirt');
  // Non-equippable (the lens) and wrong-slot ids → removed.
  // (No item is non-equippable today; flip the owned lens to non-equippable for this case, restored after.)
  const lensItem = byPart('UpperFace_RoundGlassesLens'); lensItem.equippable = false;
  try {
    r = backUnchanged(stored(outfit({ upperFace: 'upperface_roundglasseslens', gloves: 'hat_fedora', hat: 'hat_fedora', top: 'top_tanktop' }), null, ['hat_fedora', 'upperface_roundglasseslens']));
    assert.equal(r.loadouts.city.parts.upperFace, null); assert.equal(r.loadouts.city.parts.gloves, null); assert.equal(r.sanitized.city, true);
    assert.equal(r.loadouts.city.parts.hat, 'hat_fedora', 'valid items survive (repair is per slot, not a reset)'); assert.equal(r.loadouts.city.parts.top, 'top_tanktop');
  } finally { lensItem.equippable = true; }
  // Hide-rule interaction 1: an unowned Bottom-hiding top is replaced by the (non-hiding) starter top, so the
  // now-required bottom is refilled with its first starter.
  r = backUnchanged(stored(outfit({ top: 'top_sundress', bottom: null })));
  assert.equal(r.loadouts.city.parts.top, 'top_tshirt'); assert.equal(r.loadouts.city.parts.bottom, 'bottom_skinnyjeans');
  // Hide-rule interaction 2: the same outfit while still owned is clean (bottom stays null under the hider).
  r = backUnchanged(stored(outfit({ top: 'top_sundress', bottom: null }), null, ['top_sundress']));
  assert.equal(r.loadouts.city.parts.bottom, null); assert.equal(r.sanitized.city, false);
  // Hide-rule interaction 3: a stored bottom under a valid hider (possible after a pack audit adds `hides`) → bottom null, colours dropped.
  r = backUnchanged(stored(outfit({ top: 'top_overall', bottom: 'bottom_skinnyjeans' }, { bottom: ['#123456'] }), null, ['top_overall']));
  assert.equal(r.loadouts.city.parts.bottom, null); assert.equal('bottom' in r.loadouts.city.colors, false); assert.equal(r.sanitized.city, true);
  // Colours that no longer fit the item (colorChannels shrank, bad hex) are dropped; the item stays.
  r = backUnchanged(stored(outfit({ hat: 'hat_fedora' }, { hat: ['#111111', '#222222', '#333333'], socks: ['#111111'] }), null, ['hat_fedora']));
  assert.equal(r.loadouts.city.parts.hat, 'hat_fedora'); assert.deepEqual(r.loadouts.city.colors, {}); assert.equal(r.sanitized.city, true);
  // Identity repair: off-whitelist face option / shape / preset → reset, flags both loadouts.
  const badIdent = { ...ident, preset: 'Zell', faceLayers: { ...ident.faceLayers, head: 'Head_Retired', faceDetails: 'FaceDetail_Gone' }, shapes: { Belly: 20, Tail: 3 } }; // Tail: well-typed but unknown → sanitised (out-of-range weights fail closed instead, see the type test)
  const st = W.readWardrobeState({ schemaVersion: 'wardrobe-3', entitlements: [], identity: badIdent, loadouts: { city: outfit({}), field: outfit({}) } });
  r = backUnchanged(st);
  assert.deepEqual(r.sanitized, { city: true, field: true });
  assert.equal(r.loadouts.city.preset, null); assert.equal(r.loadouts.city.faceLayers.head, 'Head_AnimeYoung'); assert.equal(r.loadouts.city.faceLayers.faceDetails, null);
  assert.deepEqual(r.loadouts.city.shapes, { Belly: 20 });
  // A required layer is repaired to the Default_Boy value (not merely the first option): pupil → Pupil_Round.
  const badPupil = W.readWardrobeState({ schemaVersion: 'wardrobe-3', entitlements: [], identity: { ...ident, faceLayers: { ...ident.faceLayers, pupil: 'Pupil_Retired' } }, loadouts: { city: outfit({}), field: null } });
  assert.equal(W.readLoadouts(badPupil).loadouts.city.faceLayers.pupil, 'Pupil_Round');
  // A pre-preset stored identity (no preset key) is NOT a repair.
  const { preset, ...noPreset } = ident;
  assert.deepEqual(W.readLoadouts(W.readWardrobeState({ schemaVersion: 'wardrobe-3', entitlements: [], identity: noPreset, loadouts: { city: outfit({}), field: null } })).sanitized, { city: false, field: false });
  // status surfaces `sanitized`; equip persists the clean version for the loadout it saves.
  const dirty = stored(outfit({ top: 'top_tshirt' }), outfit({ hat: 'hat_retired' }), ['hat_retired']);
  const status = W.wardrobeStatus({}, dirty);
  assert.deepEqual(status.sanitized, { city: false, field: true }); assert.equal(status.loadouts.field.parts.hat, null);
  const saved = W.applyEquip({}, dirty, equipCmd(status.loadouts.field, 'fix', 'field'));
  assert.equal(saved.state.loadouts.field.parts.hat, null); assert.deepEqual(saved.reply.sanitized, { city: false, field: false });
});

test('stored-doc nested TYPE checks fail closed (unavailable); well-typed-but-stale values are sanitised instead', () => {
  const b = base();
  const ident = { preset: null, faceLayers: b.faceLayers, shapes: { Weight: 10 }, colors: { skin: '#C08060' } };
  const outfit = { parts: { ...b.parts }, colors: { top: ['#112233'] } };
  const doc = (identity = ident, city = outfit, field = null) => ({ schemaVersion: 'wardrobe-3', entitlements: [], identity, loadouts: { city, field } });
  assert.doesNotThrow(() => W.readWardrobeState(doc()));
  const typeDefects = {
    'shapes.Weight string': doc({ ...ident, shapes: { Weight: '10' } }),
    'shapes NaN': doc({ ...ident, shapes: { Weight: NaN } }),
    'shapes out of 0..100': doc({ ...ident, shapes: { Weight: 150 } }),
    'shapes negative': doc({ ...ident, shapes: { Belly: -1 } }),
    'colors.skin number': doc({ ...ident, colors: { skin: 0xC08060 } }),
    'colors.skin short hex': doc({ ...ident, colors: { skin: '#FFF' } }),
    'faceLayers value number': doc({ ...ident, faceLayers: { ...b.faceLayers, head: 3 } }),
    'faceLayers value object': doc({ ...ident, faceLayers: { ...b.faceLayers, head: { id: 'x' } } }),
    'preset number': doc({ ...ident, preset: 7 }),
    'parts unknown slot key': doc(ident, { ...outfit, parts: { ...b.parts, cape: 'cape_red' } }),
    'parts numeric item id': doc(ident, { ...outfit, parts: { ...b.parts, hat: 42 } }),
    'parts value array': doc(ident, { ...outfit, parts: { ...b.parts, hat: ['hat_fedora'] } }),
    'colors.top string': doc(ident, { ...outfit, colors: { top: '#112233' } }),
    'colors.top bad hex inside': doc(ident, { ...outfit, colors: { top: ['#112233', 'red'] } }),
    'colors unknown slot key': doc(ident, { ...outfit, colors: { cape: ['#112233'] } }),
    'field defect too': doc(ident, outfit, { ...outfit, parts: { ...b.parts, top: 1 } }),
  };
  for (const [name, d] of Object.entries(typeDefects)) assert.throws(() => W.readWardrobeState(d), e => e.code === 'unavailable', name);
  // Well-typed but stale → readable, and repaired by readLoadouts (not a type defect).
  const stale = W.readWardrobeState(doc({ ...ident, preset: 'Zell', faceLayers: { ...b.faceLayers, head: 'Head_Retired', retiredLayer: 'X' }, shapes: { Weight: 10, Tail: 50 } },
    { parts: { ...b.parts, hat: 'hat_retired', top: 'top_fullsuit' }, colors: { top: ['#112233'] } }));
  const r = W.readLoadouts(stale);
  assert.deepEqual(r.sanitized, { city: true, field: true });
  assert.equal(r.loadouts.city.preset, null); assert.equal(r.loadouts.city.faceLayers.head, 'Head_AnimeYoung'); assert.deepEqual(r.loadouts.city.shapes, { Weight: 10 });
  assert.equal(r.loadouts.city.parts.hat, null); assert.equal(r.loadouts.city.parts.top, 'top_tshirt');
  // A purchase never writes a malformed doc back: it fails closed before any write.
  assert.throws(() => W.readWardrobeState(typeDefects['shapes.Weight string']), e => e.code === 'unavailable');
});

test('manifest order is (type, bozoPart) and the default recipe ids are pinned (order cannot silently shift)', () => {
  const keys = MANIFEST.map(e => [e.type, e.bozoPart]);
  const sorted = [...keys].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  assert.deepEqual(keys, sorted, 'bozoWardrobeManifest.json must stay sorted by (type, bozoPart), ordinal');
  assert.deepEqual(W.defaultRecipe().parts, {
    hairFront: 'hairfront_lynxfringe', hairBack: 'hairback_messyhair', top: 'top_tshirt', bottom: 'bottom_skinnyjeans', feet: 'feet_simplesneakers',
    gloves: null, hat: null, headAcc: null, upperFace: null, lowerFace: null, neck: null, leggings: null, socks: null,
  });
  assert.deepEqual(W.defaultRecipe().faceLayers, {
    head: 'Head_AnimeYoung', body: 'Body_AnimeBasic', bodyType: null, eyes: 'Eyes_AnimeBasic', pupil: 'Pupil_Round', eyeShine: 'EyeShine_DoubleRound',
    eyeBrows: 'Brows_ThickBrows', eyeLashes: 'EyeLashes_ShortLashes', teeth: 'Teeth_AnimeBasicTeeth', makeUpCheeks: null, makeUpEyes: null, makeUpLips: null,
    faceDetails: null, faceTexture: null, underUpper: null, underLower: 'UnderLower_SimpleBoxers',
  });
  assert.equal(W.defaultRecipe().preset, 'Default_Boy'); assert.equal(W.defaultRecipe().heightScale, 1);
  assert.equal(C.GLOBAL_COLOR_DEFAULTS.skin, '#F5CAB0', 'BoZo starter skin'); assert.deepEqual(C.GLOBAL_COLOR_DEFAULTS, { skin: '#F5CAB0', hair: '#2B2B2B', eyes: '#3A6EA5' });
  // Boutique listing order follows the manifest.
  const V = require('../lib/lib/vendors.js');
  const listed = V.buildCatalog({ holosTokens: 0 }, 'boutique', 0, []).listings.map(l => l.details.bozoPart);
  assert.deepEqual(listed, MANIFEST.map(e => e.bozoPart).filter(p => ITEMS.find(i => i.bozoPart === p).sellable));
});

test('identity.heightScale (Pak 2026-10-03): shorter only, [0.90, 1.00], default 1.00; canonical, fingerprinted, shared, returned everywhere', () => {
  assert.deepEqual([C.HEIGHT_SCALE_MIN, C.HEIGHT_SCALE_MAX, C.HEIGHT_SCALE_DEFAULT], [0.9, 1, 1]);
  for (const v of [0.9, 0.95, 0.9999, 1]) assert.equal(W.validateRecipe({ ...base(), heightScale: v }).heightScale, v, `edge ${v}`);
  const absent = base(); delete absent.heightScale; assert.equal(W.validateRecipe(absent).heightScale, 1, 'absent → 1.00');
  for (const v of [0.8999, 1.0001, 1.1, 0, -1, NaN, Infinity, '0.95', null, [0.95], true]) invalid(() => W.validateRecipe({ ...base(), heightScale: v }), `heightScale ${JSON.stringify(v)}`);
  assert.equal(W.commandFingerprint(equipCmd(absent)), W.commandFingerprint(equipCmd({ ...base(), heightScale: 1 })), 'absent ≡ 1.00');
  assert.notEqual(W.commandFingerprint(equipCmd({ ...base(), heightScale: 0.95 })), W.commandFingerprint(equipCmd({ ...base(), heightScale: 0.96 })));
  // Shared identity: a city save sets it for field too; returned in every reply; status catalog whitelist.
  const s1 = W.applyEquip({}, fresh(), equipCmd({ ...base(), heightScale: 0.92 }, 'c', 'city'));
  assert.equal(s1.state.identity.heightScale, 0.92);
  for (const l of ['city', 'field']) assert.equal(s1.reply.loadouts[l].heightScale, 0.92, l);
  assert.equal(W.wardrobeStatus({}, fresh()).loadouts.city.heightScale, 1);
  assert.deepEqual(W.wardrobeStatus({}, fresh()).catalog.heightScale, { min: 0.9, max: 1, default: 1 });
  // Stored docs: absent (pre-height identity) reads as 1.00 without a repair; a bad stored value fails closed.
  const b = base();
  const ident = { preset: null, faceLayers: b.faceLayers, shapes: {}, colors: {} };
  const doc = id => ({ schemaVersion: 'wardrobe-3', entitlements: [], identity: id, loadouts: { city: { parts: { ...b.parts }, colors: {} }, field: null } });
  const r = W.readLoadouts(W.readWardrobeState(doc(ident)));
  assert.equal(r.loadouts.city.heightScale, 1); assert.deepEqual(r.sanitized, { city: false, field: false });
  for (const v of [1.2, 0.5, '1', null, NaN]) assert.throws(() => W.readWardrobeState(doc({ ...ident, heightScale: v })), e => e.code === 'unavailable', `stored heightScale ${v}`);
  assert.equal(W.readLoadouts(W.readWardrobeState(doc({ ...ident, heightScale: 0.9 }))).loadouts.city.heightScale, 0.9);
});

test('Default_Boy defaults (Unity preset data, 2026-10-04): identity, shapes, starter outfit; validated at load', () => {
  const d = W.defaultRecipe();
  assert.equal(d.preset, 'Default_Boy'); assert.equal(d.heightScale, 1); assert.deepEqual(d.colors, {});
  assert.deepEqual(d.shapes, { BodyType: 45, NeckThickness: 27, Weight: 15, EyeRoundness: 46, Roundness: 2, Sharpness: 85 });
  assert.deepEqual(Object.keys(d.shapes), C.SHAPE_KEYS.filter(k => k in d.shapes), 'canonical: SHAPE_KEYS order (body keys, then the face union)');
  assert.deepEqual(Object.keys(d.shapes), ['BodyType', 'NeckThickness', 'Weight', 'Sharpness', 'EyeRoundness', 'Roundness']);
  assert.deepEqual(W.validateRecipe(d), d, 'the default is itself canonical and valid');
  assert.equal(C.GLOBAL_COLOR_DEFAULTS.skin, '#F5CAB0');
  // Load-time validation rejects a broken default.
  const items = C.WARDROBE_ITEMS;
  assert.doesNotThrow(() => C.validateDefaults(items));
  assert.throws(() => C.validateDefaults(items, { ...C.DEFAULT_FACE_LAYERS, head: null }), /face layer head/);
  assert.throws(() => C.validateDefaults(items, { ...C.DEFAULT_FACE_LAYERS, pupil: 'Pupil_Ghost' }), /face layer pupil/);
  assert.throws(() => { const { teeth, ...missing } = C.DEFAULT_FACE_LAYERS; C.validateDefaults(items, missing); }, /teeth missing/);
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, { Weight: 150 }), /shape Weight/);
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, { Tail: 1 }), /shape Tail/);
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, C.DEFAULT_SHAPES, { ...C.DEFAULT_PARTS, top: 'Top_Overall' }), /part top/, 'not a starter (and a hider)');
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, C.DEFAULT_SHAPES, { ...C.DEFAULT_PARTS, top: 'Top_FullSuit' }), /part top/, 'not a starter (no hides)');
  const hidingTshirt = items.map(i => i.bozoPart === 'Top_Tshirt' ? { ...i, hidesSlots: ['bottom'] } : i);
  assert.throws(() => C.validateDefaults(hidingTshirt), /part top/, 'a starter that hides a slot cannot be a default');
  const conflictingTshirt = items.map(i => i.bozoPart === 'Top_Tshirt' ? { ...i, incompatibleSlots: ['hat'] } : i);
  assert.throws(() => C.validateDefaults(conflictingTshirt), /part top/, 'nor one with incompatibilities');
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, C.DEFAULT_SHAPES, { ...C.DEFAULT_PARTS, top: 'Bottom_SkinnyJeans' }), /part top/, 'wrong slot');
  assert.throws(() => { const { feet, ...noFeet } = C.DEFAULT_PARTS; C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, C.DEFAULT_SHAPES, noFeet); }, /slot feet empty/);
  assert.throws(() => C.validateDefaults(items, C.DEFAULT_FACE_LAYERS, C.DEFAULT_SHAPES, { ...C.DEFAULT_PARTS, cape: 'Top_Tshirt' }), /slot unknown/);
});

// ---- pilot-look-1 (owner ruling 2, 2026-12-02): the read view the account snapshot carries (pilot-look-1 S5, S7-S9) ----
const { transactWardrobe } = require('../lib/vendors/wardrobeStore.js');
const schemaText = (rel) => readFileSync(new URL(`../../Schemas/${rel}`, import.meta.url), 'utf8');
const Ajv = require('ajv');
/** The wardrobes/{uid} document behind Schemas/fixtures/pilot-look-1.saved.json (saved city, preset Kenji, heightScale 0.95,
 *  top_simplehoodie, hair #AA3300, field unsaved; face shapes mixed so the canonical SHAPE_KEYS order is visible). */
const savedLookState = () => ({
  schemaVersion: 'wardrobe-3', entitlements: [],
  identity: {
    preset: 'Kenji', heightScale: 0.95,
    faceLayers: { head: 'Head_AnimeYoung', body: 'Body_AnimeBasic', bodyType: null, eyes: 'Eyes_AnimeBasic', pupil: 'Pupil_Round', eyeShine: 'EyeShine_DoubleRound', eyeBrows: 'Brows_ThickBrows', eyeLashes: 'EyeLashes_ShortLashes', teeth: 'Teeth_AnimeBasicTeeth', makeUpCheeks: null, makeUpEyes: null, makeUpLips: null, faceDetails: null, faceTexture: null, underUpper: 'UnderUpper_SimpleUnderShirt', underLower: 'UnderLower_SimpleBoxers' },
    shapes: { BodyType: 45, Muscle: 20, Sharpness: 60, EyeRoundness: 30 }, colors: { skin: '#F5CAB0', hair: '#AA3300' },
  },
  loadouts: { city: { parts: { hairFront: 'hairfront_lynxfringe', hairBack: 'hairback_messyhair', top: 'top_simplehoodie', bottom: 'bottom_skinnyjeans', feet: 'feet_simplesneakers', gloves: null, hat: null, headAcc: null, upperFace: null, lowerFace: null, neck: null, leggings: null, socks: null }, colors: { top: ['#1F8FFF'] } }, field: null },
});
/** canonical (sorted by bozoPart, keys sorted, compact) sha256 of the BoZo manifest; Unity's U13 pins the same constant for
 *  Assets/HoloCity/Resources/PilotBozo/WardrobeManifest.json (the two copies differ only in formatting and entry order). */
const BOZO_MANIFEST_CANONICAL_SHA256 = '09e084214efc8136b706784583fea99a2af2af82f7d4305bcbbd5137494697ef';
/** Byte-identical copy of Unity PilotBozoRecipe.ServerShapeKeys (the order ToServerRecipe writes shapes in). */
const UNITY_SERVER_SHAPE_KEYS = ['Belly', 'BodyType', 'ButtSize', 'Chest', 'Curvy', 'Muscle', 'NeckThickness', 'WaistSize', 'Weight',
  'EarAngle', 'EarsElf', 'EyeLidHeight', 'EyesOuterCornersHigh', 'EyesOuterCornersLow', 'EyesSquare', 'IrisSize', 'LowerBrows', 'MouthThin', 'MouthWide',
  'NoseBridgeCurve', 'NoseTiltDown', 'NoseTiltUp', 'NoseWidth', 'RaiseBrows', 'Sharpness', 'Squareness', 'Stern', 'EarLength', 'EyeRoundness', 'Maturity', 'MouthWidth', 'Roundness'];

test('pilot-look-1 S5: pilotLookView is the status loadouts / saved / sanitized subset: owned hat kept; entitlement gone → stripped and sanitized; unsaved field mirrors city; malformed → null', () => {
  let st = { ...fresh(), entitlements: [id('Hat_Fedora')] };
  const r = base(); r.parts.hat = id('Hat_Fedora');
  st = W.applyEquip({}, st, equipCmd(r)).state;
  const v = W.pilotLookView(structuredClone(st));
  assert.deepEqual(Object.keys(v), ['schemaVersion', 'saved', 'sanitized', 'loadouts']);
  assert.deepEqual(Object.keys(v.loadouts), ['city', 'field']);
  assert.equal(v.schemaVersion, 'wardrobe-3');
  assert.equal(v.loadouts.city.parts.hat, 'hat_fedora'); assert.deepEqual(v.saved, { city: true, field: false }); assert.deepEqual(v.sanitized, { city: false, field: false });
  assert.deepEqual(v.loadouts.field, v.loadouts.city, 'an unsaved field reads as a copy of city');
  const gone = W.pilotLookView({ ...structuredClone(st), entitlements: [] });
  assert.equal(gone.loadouts.city.parts.hat, null, 'unowned → stripped on read'); assert.deepEqual(gone.sanitized, { city: true, field: true });
  // A saved field, a stale identity (retired face option) and the never-saved pilot.
  const field = base(); field.parts.top = id('Top_TankTop');
  const withField = W.applyEquip({}, st, equipCmd(field, 'f1', 'field')).state;
  const stale = structuredClone(st); stale.identity.faceLayers.pupil = 'Pupil_Retired';
  const states = [st, { ...st, entitlements: [] }, withField, stale, fresh(), savedLookState()];
  for (const s of states) {
    const status = W.wardrobeStatus({ holosTokens: 5 }, structuredClone(s));
    const view = W.pilotLookView(structuredClone(s));
    assert.deepEqual(view, { schemaVersion: 'wardrobe-3', saved: status.saved, sanitized: status.sanitized, loadouts: status.loadouts }, 'same view() as status: they cannot drift');
    for (const k of ['city', 'field']) assert.equal(JSON.stringify(W.validateRecipe(view.loadouts[k])), JSON.stringify(view.loadouts[k]), `${k} is a canonical, valid equip recipe`);
  }
  assert.equal(W.pilotLookView(structuredClone(withField)).loadouts.field.parts.top, 'top_tanktop');
  assert.equal(W.pilotLookView(structuredClone(stale)).sanitized.city, true);
  const none = W.pilotLookView(undefined);
  assert.deepEqual(none.saved, { city: false, field: false }); assert.deepEqual(none.loadouts.city, W.defaultRecipe());
  for (const bad of [null, 7, 'x', [], { schemaVersion: 'wardrobe-2', entitlements: [], identity: null, loadouts: { city: null, field: null } }, { ...fresh(), entitlements: 'x' }, { ...fresh(), loadouts: { city: { parts: {}, colors: {} }, field: null } }])
    assert.equal(W.pilotLookView(bad), null, JSON.stringify(bad));
  const input = savedLookState(), copy = structuredClone(input);
  W.pilotLookView(input); assert.deepEqual(input, copy, 'reads only');
});

test('pilot-look-1 S7: Schemas/fixtures/pilot-look-1.saved.json is pilotLookView of its state byte for byte, and every view validates against Schemas/pilot-look-1.json', () => {
  const text = schemaText('fixtures/pilot-look-1.saved.json');
  assert.equal(JSON.stringify(W.pilotLookView(savedLookState()), null, 2) + '\n', text, 'the fixture is the server output (2-space JSON + newline)');
  const fixture = JSON.parse(text);
  assert.equal(fixture.loadouts.city.preset, 'Kenji'); assert.equal(fixture.loadouts.city.heightScale, 0.95);
  assert.equal(fixture.loadouts.city.parts.top, 'top_simplehoodie'); assert.equal(fixture.loadouts.city.colors.hair, '#AA3300');
  assert.deepEqual(fixture.saved, { city: true, field: false }); assert.deepEqual(fixture.loadouts.field, fixture.loadouts.city);
  assert.deepEqual(Object.keys(fixture.loadouts.city.shapes), ['BodyType', 'Muscle', 'Sharpness', 'EyeRoundness'], 'canonical SHAPE_KEYS order, not alphabetical');
  const validate = new Ajv({ allErrors: true }).compile(JSON.parse(schemaText('pilot-look-1.json')));
  const ok = (v, msg) => assert.equal(validate(v), true, `${msg}: ${JSON.stringify(validate.errors)}`);
  ok(fixture, 'saved fixture');
  const r = base(); r.parts.hat = id('Hat_Fedora'); r.parts.top = id('Top_FullSuit'); r.colors = { top: ['#111111', '#222222', '#333333'], hair: '#123456' };
  const owned = W.applyEquip({}, { ...fresh(), entitlements: [id('Hat_Fedora'), id('Top_FullSuit')] }, equipCmd(r)).state;
  for (const s of [undefined, fresh(), owned, { ...owned, entitlements: [] }]) ok(W.pilotLookView(structuredClone(s)), JSON.stringify(s)?.slice(0, 40));
  const town = JSON.parse(schemaText('fixtures/pilot-look-1.town-default.json'));
  ok({ schemaVersion: 'wardrobe-3', saved: { city: true, field: false }, sanitized: { city: false, field: false }, loadouts: { city: town, field: town } }, 'TownDefault as a saved look');
  // Known-bad controls: the schema can fail.
  const lower = structuredClone(fixture); lower.loadouts.city.colors.hair = '#aa3300';
  const extra = structuredClone(fixture); extra.catalog = {};
  const noSan = structuredClone(fixture); delete noSan.sanitized;
  const shortParts = structuredClone(fixture); delete shortParts.loadouts.field.parts.socks;
  const tall = structuredClone(fixture); tall.loadouts.city.heightScale = 1.05;
  const v4 = structuredClone(fixture); v4.schemaVersion = 'wardrobe-4';
  for (const [bad, why] of [[lower, 'lower-case hex'], [extra, 'extra key'], [noSan, 'no sanitized'], [shortParts, 'a missing slot'], [tall, 'taller than 1.0'], [v4, 'another schema']]) assert.equal(validate(bad), false, why);
});

test('pilot-look-1 S8 (U13 server side): the canonical sha256 of the BoZo manifest is the constant Unity pins for its Resources copy', () => {
  const canonical = (m) => JSON.stringify([...m].sort((a, b) => (a.bozoPart < b.bozoPart ? -1 : a.bozoPart > b.bozoPart ? 1 : 0)).map(e => Object.fromEntries(Object.keys(e).sort().map(k => [k, e[k]]))));
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  assert.equal(sha(canonical(C.BOZO_MANIFEST)), BOZO_MANIFEST_CANONICAL_SHA256);
  assert.equal(sha(canonical(MANIFEST)), BOZO_MANIFEST_CANONICAL_SHA256, 'the JSON file itself');
  // Controls: the raw file bytes hash differently (so formatting / order cannot matter), and one changed entry changes the hash.
  assert.notEqual(sha(readFileSync(new URL('../src/lib/data/bozoWardrobeManifest.json', import.meta.url), 'utf8')), BOZO_MANIFEST_CANONICAL_SHA256);
  const bumped = MANIFEST.map(e => e.bozoPart === 'Hat_Fedora' ? { ...e, colorChannels: e.colorChannels + 1 } : e);
  assert.notEqual(sha(canonical(bumped)), BOZO_MANIFEST_CANONICAL_SHA256);
});

test('pilot-look-1 S9: the TownDefault fixture is already canonical; a starter-only pilot equips it as city through the real store and reads it back byte for byte', async () => {
  const text = schemaText('fixtures/pilot-look-1.town-default.json');
  assert.ok(text.endsWith('}\n') && !text.slice(0, -1).includes('\n'), 'one compact line (Formatting.None) + newline');
  const town = JSON.parse(text), line = text.trim();
  assert.equal(JSON.stringify(W.validateRecipe(town)), line, 'validateRecipe leaves it byte-identical (key order, hex case, heightScale 1, SHAPE_KEYS order)');
  assert.ok(Object.values(town.parts).every(p => p === null || C.WARDROBE_ITEM_BY_ID.get(p).starter), 'starter items only');
  const db = fakeDb();
  db.put('users/u-town', { holosTokens: 0 });
  const reply = await transactWardrobe(db, 'u-town', { schemaVersion: 'wardrobe-3', operation: 'equip', loadout: 'city', requestId: 'town-default-1', recipe: town });
  assert.equal(JSON.stringify(reply.loadouts.city), line, 'the equip reply carries it unchanged');
  assert.deepEqual(reply.saved, { city: true, field: false }); assert.deepEqual(reply.sanitized, { city: false, field: false });
  assert.deepEqual(db.read('wardrobes/u-town').entitlements, [], 'no entitlement needed');
  const look = W.pilotLookView(db.read('wardrobes/u-town'));
  assert.equal(JSON.stringify(look.loadouts.city), line, 'read back unchanged'); assert.equal(JSON.stringify(look.loadouts.field), line);
  // The never-saved base is NOT the server default (pilot-look-1: clients never render defaultRecipe()).
  const d = W.defaultRecipe();
  assert.deepEqual(d.colors, {}); assert.deepEqual(town.colors.skin, '#F5CAB0'); assert.equal(town.colors.hair, '#7E5F55'); assert.equal(town.colors.eyes, '#FF6234');
  assert.notDeepEqual(town.faceLayers, d.faceLayers, 'Unity keeps its required undershirt'); assert.notDeepEqual(town.shapes, d.shapes);
  assert.deepEqual({ ...town.faceLayers, underUpper: null }, d.faceLayers, 'otherwise the same Default_Boy face layers');
  assert.deepEqual(town.parts, d.parts, 'and the same starter outfit');
});

test('pilot-look-1 (guard): Unity\'s copy of the canonical shape-key order equals SHAPE_KEYS', () => {
  assert.deepEqual(C.SHAPE_KEYS, UNITY_SERVER_SHAPE_KEYS);
  // Control: the order is not alphabetical inside the face keys, so a sorted copy would write different bytes.
  assert.notDeepEqual([...C.SHAPE_KEYS.slice(0, 9), ...C.SHAPE_KEYS.slice(9).sort()], UNITY_SERVER_SHAPE_KEYS);
});
