import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDesktopAccountReply } from '../../../../functions/src/desktop/desktopAccountReply';
import { STORY_HOLOZONES } from '../../../../functions/src/story/storyFlags';

// Host-backed contract tests only: mobile has no desktop-account transport/store consumer yet.
const versions = ['desktop-account-1', 'desktop-account-2', 'desktop-account-3'] as const;
const defaults = { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false };
const units = { light: 1, medium: 0, heavy: 2 };
// STORY_HOLOZONES (Pak 2026-11-28): every case pins the switch itself, so these contracts hold whichever way it ships.
const shippedOpenForAll = STORY_HOLOZONES.openForAll;
afterEach(() => { STORY_HOLOZONES.openForAll = shippedOpenForAll; });

describe('desktop account host storyFlags contract available to mobile (zones closed: stored flags as read)', () => {
  beforeEach(() => { STORY_HOLOZONES.openForAll = false; });
  it.each(versions)('%s defaults all four fields without mutating the source profile', version => {
    const profile = { holobots: [], blueprints: { ace: 1 } };
    const before = structuredClone(profile);
    const reply = buildDesktopAccountReply(profile, 'throwaway-desktop', version, units);
    expect(reply).toMatchObject({ schemaVersion: version, uid: 'throwaway-desktop', storyFlags: defaults });
    expect(reply.buddyUnits).toEqual(version === 'desktop-account-1' ? 3 : units);
    expect(profile).toEqual(before);
  });

  it.each(versions)('%s preserves boolean gates and numeric tournament counts at every stage', version => {
    for (const tournamentsWon of [0, 1, 2, 3]) for (const holoZonesArcBuilt of [false, true]) {
      const storyFlags = { ...defaults, arenaGatheringSeen: true, tournamentsWon, arenaArcBuilt: tournamentsWon === 3, holoZonesArcBuilt };
      const reply = buildDesktopAccountReply({ storyFlags }, 'throwaway-desktop', version, units);
      expect(reply.storyFlags).toEqual(storyFlags);
      expect(reply.storyFlags).not.toBe(storyFlags);
    }
  });

  it('fills missing fields while preserving gathered progress instead of resetting the account', () => {
    const storyFlags = { arenaGatheringSeen: true };
    const reply = buildDesktopAccountReply({ storyFlags }, 'throwaway-desktop', 'desktop-account-3', units);
    expect(reply.storyFlags).toEqual({ ...defaults, arenaGatheringSeen: true });
    expect(storyFlags).toEqual({ arenaGatheringSeen: true });
  });
});

describe('desktop account host storyFlags contract available to mobile (zones open for all: exact reads report the zone gate)', () => {
  beforeEach(() => { STORY_HOLOZONES.openForAll = true; });
  const open = { ...defaults, holoZonesArcBuilt: true };
  it.each(versions)('%s reports holoZonesArcBuilt true on a defaulted account without writing it to the profile', version => {
    const profile = { holobots: [], blueprints: { ace: 1 } };
    const before = structuredClone(profile);
    expect(buildDesktopAccountReply(profile, 'throwaway-desktop', version, units)).toMatchObject({ schemaVersion: version, storyFlags: open });
    expect(profile).toEqual(before);
  });

  it.each(versions)('%s opens the zones at every tournament stage and leaves the stored flags false', version => {
    for (const tournamentsWon of [0, 1, 2, 3]) {
      const storyFlags = { ...defaults, arenaGatheringSeen: true, tournamentsWon, arenaArcBuilt: tournamentsWon === 3 };
      const reply = buildDesktopAccountReply({ storyFlags }, 'throwaway-desktop', version, units);
      expect(reply.storyFlags).toEqual({ ...storyFlags, holoZonesArcBuilt: true });
      expect(storyFlags.holoZonesArcBuilt).toBe(false);
    }
  });

  it('fills missing fields as open without touching the stored partial record', () => {
    const storyFlags = { arenaGatheringSeen: true };
    expect(buildDesktopAccountReply({ storyFlags }, 'throwaway-desktop', 'desktop-account-3', units).storyFlags).toEqual({ ...open, arenaGatheringSeen: true });
    expect(storyFlags).toEqual({ arenaGatheringSeen: true });
  });
});

describe('desktop account host storyFlags repair (zones closed and open for all)', () => {
  // host-crawl-fixes-1 (Pak: repair, not refuse): malformed or inconsistent stored flags no longer refuse the reply.
  // The host answers with the locked-side display read (functions/src/story/storyFlags.ts readStoryFlagsTolerant):
  // a non-boolean flag reads false, a tournamentsWon outside the integers 0..3 reads 0, arenaArcBuilt reads true only
  // when it is stored true AND tournamentsWon is 3, and no tournament unlock is announced from a non-exact read.
  // A display fallback never opens the zones, even while STORY_HOLOZONES.openForAll (desktopAccountReply: exact reads only).
  it.each<[unknown, Partial<typeof defaults>]>([
    [null, {}], [[], {}], ['flags', {}],
    [{ tournamentsWon: -1 }, {}], [{ tournamentsWon: 4 }, {}], [{ tournamentsWon: 1.5 }, {}],
    [{ tournamentsWon: '2' }, {}], [{ tournamentsWon: true }, {}], [{ tournamentsWon: null }, {}],
    [{ arenaGatheringSeen: 1 }, {}], [{ arenaArcBuilt: true }, {}], [{ tournamentsWon: 3, arenaArcBuilt: false }, { tournamentsWon: 3 }],
    [{ holoZonesArcBuilt: 'false' }, {}],
  ])('repairs malformed host state to the locked-side display read: %j', (storyFlags, unlocked) => {
    const source = structuredClone(storyFlags);
    for (const openForAll of [false, true]) for (const version of versions) {
      STORY_HOLOZONES.openForAll = openForAll;
      const reply = buildDesktopAccountReply({ storyFlags }, 'throwaway-desktop', version, units);
      expect(reply.storyFlags).toEqual({ ...defaults, ...unlocked });
      expect(reply.tournamentUnlocks).toEqual([]);
    }
    expect(storyFlags).toEqual(source);
  });
});
