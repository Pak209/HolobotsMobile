import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db } from '../admin';
import { CUP_LIVE_SCHEMA, CupLiveError } from './cupLive';
import { transactCupLive } from './cupLiveStore';
import { transactTournamentBracket } from './tournamentBracketStore';
import { StoryError } from './storyFlags';
export const tournamentBracketHost=onCall(async request=>{
  if (!request.auth) throw new HttpsError('unauthenticated','Sign in to advance a tournament.');
  // cup-live-1 (a cup whose own bouts are fought live) shares this callable; every other request goes the way it always went.
  const live=(request.data as { schemaVersion?:unknown } | null)?.schemaVersion===CUP_LIVE_SCHEMA;
  try { return live?await transactCupLive(db,request.auth.uid,request.data):await transactTournamentBracket(db,request.auth.uid,request.data); }
  catch(e) {
    if (e instanceof CupLiveError) throw new HttpsError(e.code==='invalid_request'?'invalid-argument':e.code==='unavailable'||e.code==='live_unavailable'?'unavailable':'failed-precondition',e.code,
      {...(e.detail??{}),rejectionCode:e.code,...(e.retryAfterMs!==undefined?{retryAfterMs:e.retryAfterMs}:{})});
    if (e instanceof StoryError) throw new HttpsError(e.code==='invalid_request'?'invalid-argument':e.code==='unavailable'?'unavailable':'failed-precondition',e.code,{rejectionCode:e.code});
    throw e;
  }
});
