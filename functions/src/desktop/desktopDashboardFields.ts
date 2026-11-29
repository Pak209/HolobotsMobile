import { HOLOZONE_ZONE_TIERS } from '../lib/holoZoneRuns';
import { holoZonesArcBuiltFor, readStoryFlagsTolerant } from '../story/storyFlags';

/** Dashboard catalog mirrored from Unity db265127c dashboard-preview.json; not its fabricated pilot data.
 * zoneId is the stable destination identity. PortalTravel routes by sceneName and has no separate portal ID.
 * These are destination availability flags, never permission to issue a run or bypass its host gates.
 * A non-town zone is open only when its tier is configured (HOLOZONE_ZONE_TIERS) AND the account's host-owned
 * storyFlags.holoZonesArcBuilt is true (critic review 2026-10-17 top #1; DECISIONS #59 am. 1: the HoloZones portal
 * stays shut until the arc is built), or the HoloZones are open for every pilot (STORY_HOLOZONES, Pak 2026-11-28).
 * A closed row carries sceneName null (not travelable). Malformed or inconsistent story flags fail closed here
 * (every non-town zone closed); the snapshot still answers.
 * Unity's DesktopDashboardFields refuses the WHOLE snapshot on a sceneName missing from its SceneNames list:
 * HoloZone_SkyReach shipped with Unity PR #240; HoloZone_TideHollow needs the Unity build that registers Tide Hollow.
 * phone-parity C1: so tide_hollow / sky_reach open only for a client that lists the zone's scene in its request
 * `zoneScenes` (the scenes it can travel to). Without `zoneScenes` (every installed build) those two rows are the
 * pre-2026-11-28 closed literal, whatever the gate says. neonforest is unchanged. Run issue / settle are not affected.
 */
export function desktopDashboardFields(profile: Record<string, unknown>, zoneScenes?: ReadonlySet<string>) {
  // host-crawl-fixes-1: never throws; a non-exact (malformed / inconsistent) record shows every zone closed, matching
  // the HoloZone gates, which read the flags strictly and refuse it.
  const story = readStoryFlagsTolerant(profile.storyFlags);
  const holoZonesArcBuilt = story.exact && holoZonesArcBuiltFor(story.flags);
  const open = (id: string) => holoZonesArcBuilt && Object.prototype.hasOwnProperty.call(HOLOZONE_ZONE_TIERS, id);
  // phone-parity C1: a promoted zone row, open only when the gate opens it AND the client can load its scene.
  const promoted = (zoneId: string, displayName: string, scene: string) => {
    const on = open(zoneId) && !!zoneScenes && zoneScenes.has(scene);
    return { zoneId, displayName, statusLabel: on ? 'OPEN' : 'NOT YET AVAILABLE', isOpen: on, cardImageId: zoneId, sceneName: on ? scene : null };
  };
  return {
    username: typeof profile.username === 'string' && profile.username.trim().length > 0 ? profile.username : null,
    // Wardrobe recipes are not portrait/colourway IDs. No authoritative catalog currently supplies these.
    pilotPortraitId: null,
    pilotColourwayId: null,
    syncPoints: typeof profile.syncPoints === 'number' && Number.isSafeInteger(profile.syncPoints) && profile.syncPoints >= 0 ? profile.syncPoints : null,
    zones: [
      { zoneId: 'holocity', displayName: 'HoloCity', statusLabel: 'OPEN', isOpen: true, cardImageId: 'holocity', sceneName: 'HoloCity_Main' },
      { zoneId: 'neonforest', displayName: 'Neon Forest', statusLabel: open('neonforest') ? 'OPEN' : 'NOT YET AVAILABLE', isOpen: open('neonforest'), cardImageId: 'neonforest', sceneName: open('neonforest') ? 'HoloZone_NeonForest' : null },
      promoted('tide_hollow', 'Tide Hollow', 'HoloZone_TideHollow'),
      promoted('sky_reach', 'Sky Reach', 'HoloZone_SkyReach'),
    ],
  };
}
