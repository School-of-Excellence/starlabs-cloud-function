const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");

// Upload half of the app's Ready-check internet speed test (starlabs-angular
// specs/plans/2026-12-16-ready-check-common-component.md). The app POSTs ~400 KB of random bytes and times it;
// the body is thrown away and nothing is stored or logged. Mumbai, because most callers are in India: the
// further away it runs, the slower a good line looks. Signed-in users only, 1 MB at most.
const MAX_BYTES = 1024 * 1024;

exports.speedProbe = onRequest({ region: "asia-south1", cors: true, memory: "256MiB", timeoutSeconds: 30, maxInstances: 5 }, async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  const header = req.get("Authorization") || "";
  try {
    if (!header.startsWith("Bearer ")) throw new Error("no token");
    await admin.auth().verifyIdToken(header.slice(7));
  } catch (_) {
    return res.status(401).json({ error: "Sign-in required" });
  }
  if ((req.rawBody ? req.rawBody.length : 0) > MAX_BYTES) return res.status(413).end();
  return res.status(204).end();
});
