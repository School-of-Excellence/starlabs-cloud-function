// "Ready" means a join can work (plan: starlabs-angular specs/plans/2026-12-09-oci-ready-means-livekit-answers.md).
//
// A media node used to count as ready 8 minutes after Oracle created it, by time alone. On 6 and 9 Dec 2026 the
// master VM was running and the node was "ready", but LiveKit on the master did not answer for 20+ minutes, so the
// call page showed Join Call and every join failed ("fetch failed"). Now ready also needs LiveKit to answer.
// Pure helpers, no Firebase / Oracle / LiveKit imports, so they can be tested on their own.

const LIVEKIT_PROBE_MS = 4000;

/** 'up' | 'down' | 'unknown' from a probe result (true / false / null = no credentials in this function). */
function serviceState(probe) {
  if (probe === null || probe === undefined) return 'unknown';
  return probe ? 'up' : 'down';
}

/** Ready media nodes: the time rule's count, but 0 while LiveKit is down. 'unknown' keeps the time rule (as before). */
function readyCount(service, timeReady) {
  return service === 'down' ? 0 : (timeReady || 0);
}

/** How many nodes the time rule calls ready at `now`, from the stored readyAt list (ms). */
function timeReadyAt(readyAt, now) {
  return Array.isArray(readyAt) ? readyAt.filter(t => typeof t === 'number' && t <= now).length : 0;
}

/** Ask LiveKit something cheap. Resolves true / false, or null when this function has no LiveKit credentials. */
async function probeLivekit(RoomServiceClient, url, key, secret, timeoutMs = LIVEKIT_PROBE_MS) {
  if (!url || !key || !secret) return null;
  let timer;
  try {
    const client = new RoomServiceClient(url, key, secret);
    await Promise.race([
      client.listRooms(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs); }),
    ]);
    return true;
  } catch (err) {
    console.log(`OCI LiveKit check: down (${(err && err.message) || err})`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { LIVEKIT_PROBE_MS, serviceState, readyCount, timeReadyAt, probeLivekit };
