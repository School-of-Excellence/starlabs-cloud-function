# 2026-12-09 — OCI "ready" requires LiveKit on the master to answer

Why, decisions and evidence: starlabs-angular `specs/journals/2026-12-09-oci-ready-means-livekit-answers.md`.

## What
- **`components/ociServiceReady.js` (new, pure):**
  - `serviceState`, `readyCount` (0 while down, time rule otherwise) and `timeReadyAt`;
  - `probeLivekit`: `listRooms()` with a 4-second limit; null without credentials.
- **`OCI_endpoint.js` `collectOciStatus`:**
  - asks LiveKit when the master is running;
  - writes `master.service`, `master.serviceCheckedAtMs`, `media.instanceStates.timeReady` and `media.readyAt`;
  - sets `ready = readyCount(service, timeReady)`.
- **Secrets:** `startOciMasterHTTP`, `stopOciMasterHTTP`, `scaleOciMediaNodes` and `ociEventWebhook` now also bind the LiveKit secrets, so every status writer can do the check.
- **New `ociStatusCheck` (HTTP, signed-in):**
  - re-asks LiveKit at most once per 20 s and rewrites `ready` from `readyAt`;
  - makes no Oracle calls;
  - is exported in `index.js`.

## Revert
- **Code:** drop the `require('./ociServiceReady')` line, `checkOciLivekit`, the block before `scalingStatus`, `readyAt`, `ociStatusCheck` (+ the index export), and the added `...exports.SECRETS`.
- **Data:** the extra fields in `OCI_System/instance_status` are harmless; old apps ignore them.
