/**
 * participant360/watsonApi.js — the ONLY file in participant360 that calls Watson over HTTP (read-only).
 * Used by tools/finance.js (operator decision 2026-11-23: call a Watson HTTP endpoint; if it fails, answer from
 * participant metadata).
 *
 * CONTRACT (the Watson team builds the endpoint to this — it does not exist yet):
 *   POST <WATSON_FINANCE_URL>            e.g. https://us-central1-watson-test-19.cloudfunctions.net/getParticipantFinance
 *   header x-api-key: <WATSON_FINANCE_KEY>  (Watson compares it with its own copy of the key; else 401)
 *   body  { "email": "…", "profileid": "…" }   (Watson joins by email first, then profileid)
 *   200   { "participant": { id, pp_totalpurchasevalue, pp_totalpaid, pp_balance, pp_status, pp_frequency,
 *                            pp_installmentamount, pp_installmentspaid, pp_installmentsdue, pp_paymentday,
 *                            pp_lastpayment, currentemi, nachrecieved, paymentcommitment, billing…, … },
 *           "purchases": [ ParticipantPurchases docs, each with "id" ],
 *           "payments":  [ ParticipantPayments docs, each with "id" ],
 *           "schedule":  [ Payment Schedule rows + status (paid | overdue | upcoming | cancelled) + installmentno ],
 *           "emipause":  [ emi pause docs ] }
 *         Built in watson-cloud-functions/functions/participant-finance.js (getParticipantFinance).
 *         Field names = the Watson Firestore field names (tools/finance.js reads them unchanged).
 *         Timestamps may be ISO strings or serialised Firestore Timestamps ({_seconds, _nanoseconds}).
 *   404 or { "participant": null }  -> no Watson record for this participant
 *   401 / 403                       -> error "unauthorized" (wrong or missing key)
 *   anything else / timeout (8 s)   -> error -> finance falls back to participant metadata
 *
 * Setup (StarLabs side): param WATSON_FINANCE_URL per project (.env.<project>) + secret WATSON_FINANCE_KEY (the same
 * value Watson holds, e.g. as STARLABS_FINANCE_KEY). Either missing = not configured (no call is made; finance says so
 * and uses participant metadata). The key is only ever sent as a header, never logged or returned.
 */
const { defineString, defineSecret } = require("firebase-functions/params");

const WATSON_FINANCE_URL = defineString("WATSON_FINANCE_URL", { default: "" });
/** Listed in index.js onRequest({ secrets }); .value() is only readable inside a request. */
const WATSON_FINANCE_KEY = defineSecret("WATSON_FINANCE_KEY");
const TIMEOUT_MS = 8000;
const URL_RE = /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/;

let _urlOverride = null;
/** Tests / the probe pass their own URL. null resets to the param. */
function setUrl(u) { _urlOverride = u ?? null; }

/** -> { url } | { unavailable: reason } */
function financeUrl() {
  let raw = _urlOverride;
  if (raw == null) { try { raw = WATSON_FINANCE_URL.value(); } catch { raw = ""; } }
  raw = String(raw || "").trim();
  if (!raw) return { unavailable: "WATSON_FINANCE_URL not set" };
  if (!URL_RE.test(raw)) return { unavailable: "WATSON_FINANCE_URL is not a valid https URL" };
  return { url: raw };
}

let _keyOverride = null;
/** Tests / the probe pass their own key. null resets to the secret. */
function setKey(k) { _keyOverride = k ?? null; }

function financeKey() {
  let k = _keyOverride;
  if (k == null) { try { k = WATSON_FINANCE_KEY.value(); } catch { k = ""; } }
  return String(k || "").trim();
}

let _post = null;
/** Tests inject a fake: async (url, body, { timeout, headers }) -> { status, data }. null resets to axios. */
function setPost(fn) { _post = fn; }

async function defaultPost(url, body, cfg) {
  const axios = require("axios");
  const res = await axios.post(url, body, { timeout: cfg.timeout, validateStatus: () => true, headers: { "Content-Type": "application/json", ...cfg.headers } });
  return { status: res.status, data: res.data };
}

/** {_seconds,_nanoseconds} (a Firestore Timestamp after JSON) -> {seconds,nanoseconds}, which toIso reads. Deep. */
function revive(v) {
  if (Array.isArray(v)) return v.map(revive);
  if (v && typeof v === "object") {
    if (typeof v._seconds === "number") return { seconds: v._seconds, nanoseconds: v._nanoseconds ?? 0 };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
  }
  return v;
}

const rows = (x) => (Array.isArray(x) ? x.filter((r) => r && typeof r === "object").map(revive) : []);

/**
 * -> { status: "ok", raw: { participant, purchases, payments, schedule }, ms }
 *  | { status: "not_found", ms } | { status: "not_configured", error } | { status: "error", error, ms }
 * Never throws.
 */
async function fetchFinance({ email, profileid }) {
  const cfg = financeUrl();
  if (!cfg.url) return { status: "not_configured", error: cfg.unavailable };
  const key = financeKey();
  if (!key) return { status: "not_configured", error: "WATSON_FINANCE_KEY not set" };
  const t0 = Date.now();
  try {
    const res = await (_post || defaultPost)(cfg.url, { email: email ?? null, profileid: profileid ?? null }, { timeout: TIMEOUT_MS, headers: { "x-api-key": key } });
    const ms = Date.now() - t0;
    if (res.status === 404) return { status: "not_found", ms };
    if (res.status === 401 || res.status === 403) return { status: "error", error: `unauthorized (HTTP ${res.status}) — check WATSON_FINANCE_KEY matches the Watson key`, ms };
    if (res.status !== 200) return { status: "error", error: `HTTP ${res.status}`, ms };
    const d = res.data;
    if (!d || typeof d !== "object" || Array.isArray(d)) return { status: "error", error: "response is not a JSON object", ms };
    if (d.participant == null) return { status: "not_found", ms };
    if (typeof d.participant !== "object" || Array.isArray(d.participant)) return { status: "error", error: "participant is not an object", ms };
    return { status: "ok", ms, raw: { participant: revive(d.participant), purchases: rows(d.purchases), payments: rows(d.payments), schedule: rows(d.schedule), emipause: rows(d.emipause) } };
  } catch (err) {
    const timedOut = err && (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT" || /timeout/i.test(err.message || ""));
    return { status: "error", error: timedOut ? `timeout after ${TIMEOUT_MS / 1000} s` : `request failed: ${err?.message || err}`, ms: Date.now() - t0 };
  }
}

module.exports = { WATSON_FINANCE_URL, WATSON_FINANCE_KEY, TIMEOUT_MS, financeUrl, setUrl, setKey, setPost, fetchFinance, revive };
