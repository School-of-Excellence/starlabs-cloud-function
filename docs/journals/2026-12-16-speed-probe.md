# 2026-12-16 — speedProbe: upload speed for the Ready check

App plan: starlabs-angular `specs/plans/2026-12-16-ready-check-common-component.md`.

- **What:** signed-in POST in asia-south1. Throws the body away and answers 204. Nothing is stored.
- **Why a function:** hosting only serves files, so there was nothing to upload to.
- **Why asia-south1:** from us-central1 the distance makes a good Indian line look slow.
- **Limits:** sign-in required, 1 MB, max 5 instances, so it can't be used as a free upload target or run up cost.
- **Checked locally:** good 204, no token 401, bad token 401, too big 413, GET 405. **Not deployed.**
- **Revert:** delete `functions/components/speedProbe.js` and its export in `index.js`, regenerate `functions-manifest.json`. The app then shows "upload not tested".
