/**
 * EiFlix affiliate sign-ups and payments → SalesCRM `funnelpurchases` (2026-12-02).
 *
 * Someone opens an EiFlix link that carries an A&H affiliate code (…/web/workshop/<id>?ref=AH-NANDAK-QMS) and
 * creates an account: they become a CRM lead locked to that affiliate at once. When they later pay for the
 * workshop, the same order turns paid and the affiliate earns. Only sign-ups that carry an affiliate code are sent.
 *
 *   verifyEmailOTPNewUsers        stores the code on new_user_data: `affiliatecode` + `affiliate`
 *                                 { code, how, from, entryurl, workshopid, capturedat, utm?, fbclid? }.
 *                                 The web sends `utm` (a map of utm_* keys) and `fbclid`; `affiliateutm` /
 *                                 `affiliatefbclid` and top-level utm_* are read too, and whatever is still missing
 *                                 is read from the entry link's query.
 *   eiflixAffiliateSignupToCrm    c - new_user_data/{docid}: POST {BASE}/v1/purchases, status "pending",
 *                                 metadata.event "signup". No abandonafterminutes, so the CRM makes the person and
 *                                 the lead at once.
 *   eiflixAffiliatePaymentToCrm   c - workshoppaymentlog/{paymentid} (settleWorkshopPayment writes it once per
 *                                 payment): the same orderid, status "paid".
 *
 * orderid  "eiflix-<uid>-<workshopid or 'signup'>". The CRM keeps one order per orderid, so a resend is safe.
 * BASE     fir-sample-aae4a → salesleadcrm, starlabs-test → salescrm-test-19. Any other project sends nothing.
 * Key      Secret Manager SALESCRM_EIFLIX_KEY: a CRM per-system key, system "eiflix", scope purchases:write.
 * Switch   classify/eiflixcrm { enabled: boolean, pipelineid: string, newuserspipelineid: string }. Missing, not
 *          enabled, or no pipeline for the sign-up: nothing is sent and the user doc says `off`.
 *          `pipelineid` = "EiFlix affiliate sign-ups" (affiliate sign-ups and their payments); `newuserspipelineid` =
 *          "EiFlix New Users" (every other sign-up, 2026-12-18).
 * Outcome  new_user_data.affiliate.crm (the sign-up) and affiliate.crmpayments.<paymentid> (each payment):
 *          { status: sent | failed | retrying | off | skipped, orderid, purchaseid, result, personid, leadid,
 *            httpstatus, requestid, error, attempts, phonedropped, at }.
 * Email    new_user_data.affiliate.email (2026-12-17): the affiliate's own email, from the CRM's answer to the
 *          sign-up (`affiliate: { email }`), so it is there once affiliate.crm is `sent`. EiFlix knows only the code.
 *          Left out when the CRM sends none (no affiliate has the code, or a crmApi older than this).
 * Profile  new_user_data.affiliate.profileid (2026-12-17): the affiliate's own EiFlix profile id, from the same answer.
 *          Saved only when `participant metadata/{profileid}` exists: the CRM makes up an id for a person EiFlix
 *          never gave it, and that id is nobody here.
 * Segment  Customer.io (2026-12-17): after the CRM step, eiflixAffiliateSignupToCrm posts the new user and their
 *          affiliate to the webhook in classify/eiflixcustomerio `affiliatesegment`, once per sign-up. A sign-up without
 *          a code (2026-12-18) goes to `referralsegment` instead: { name, email, phone, referredby } (the name of the
 *          EiFlix user in `refferedprofile`, "" when nobody referred them).
 * Everyone EVERY sign-up (2026-12-18), not only affiliate ones: the same order, lead and pipeline, plus
 *          `eiflixmetadata` = the whole new_user_data doc as it was created (times as ISO), which the CRM keeps on the
 *          person and the lead. A sign-up without a code records its outcome as `new_user_data.crm` (no `affiliate`
 *          map is made for it), gets no affiliate email / profile id and no Customer.io post, and the CRM makes its
 *          lead with `noslack` (Slack for affiliate sign-ups only). Payments are still sent for affiliate users only.
 * Retries  A network error, 5xx, 408, 409 (the CRM's "two requests raced, send it again") or 429 is tried 3 times
 *          here; then the function throws and Cloud Functions retries the event (retry: true) until the event is
 *          MAX_RETRY_AGE_MS old, when it is recorded `failed`. An answer only a fix on our side ends - 401 (the key),
 *          403 (its scope), 404 (no crmApi route: the CRM not deployed yet) or a 400 that names the pipeline (the id
 *          in classify/eiflixcrm) - is tried once per event and redelivered the same way, so a fix within
 *          MAX_RETRY_AGE_MS still sends it. Any other 4xx is final. A 400 that names the phone is sent once more
 *          without the phone, so a number the CRM can't read never loses the lead.
 * Resend   scripts/eiflix-affiliate-resend.js sends again what is still not `sent` (after a fix that came too late,
 *          or a switch that was off), through handleSignup / handlePayment: affiliate sign-ups and their payments, and
 *          (2026-12-18) sign-ups without a code that the trigger recorded under `crm` as not sent. Their
 *          eiflixmetadata is the doc as it is at resend time.
 *
 * EiFlix's own friend referrals use ?ref= too (a profile id, kept as `refferedprofile`). A profile id never has a
 * dash, so an `AH-` value there is an affiliate code from a web build older than this change: it is moved to
 * `affiliatecode` and never kept as a referrer.
 *
 * The CRM side (salescrm-cloudfunction, affiliates-engine) captures a pending "eiflix" order whose metadata.event
 * is "signup" as a form capture with no commission; a paid order earns as any paid funnel purchase.
 */
const process = require("process");
const admin = require("firebase-admin");
const axios = require("axios");
const { FieldValue } = require("firebase-admin/firestore");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");

const CRM_KEY = defineSecret("SALESCRM_EIFLIX_KEY");

/** The CRM's affiliate code format (its CODE_RE), applied after trim + upper-case. */
const CODE_RE = /^AH-[A-Z0-9][A-Z0-9-]{1,30}$/;
const CRM_BASES = {
  "fir-sample-aae4a": "https://us-central1-salesleadcrm.cloudfunctions.net/crmApi",
  "starlabs-test": "https://us-central1-salescrm-test-19.cloudfunctions.net/crmApi",
};
const CONFIG_DOC = "classify/eiflixcrm";
const NEW_USERS = "new_user_data";
const WORKSHOPS = "workshopconfiguration";
const PARTICIPANTS = "participant metadata";
const SIGNUP_PRODUCT = "EiFlix sign-up";
const SIGNUP_FORM = "EiFlix sign-up";
const DEFAULT_PLATFORM = "eiflixweb";
// The CRM keeps the first 30 metadata pairs, each up to 500 characters (crm-api-common flatMap).
const METADATA_MAX_KEYS = 30;
const METADATA_MAX_LEN = 500;
// Metadata names the CRM reads with a meaning of its own: never filled from a user doc field.
const METADATA_RESERVED = new Set(["ref", "test", "page"]);
const ATTEMPT_DELAYS_MS = [0, 2000, 6000];
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRY_AGE_MS = 6 * 60 * 60 * 1000;
const RETRY_STATUSES = new Set([408, 409, 429]);
// Answers only a fix on our side ends (key, scope, crmApi not deployed): redelivered, never retried inside one run.
const FIX_STATUSES = new Set([401, 403, 404]);
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UTM_KEY_RE = /^utm_[a-z0-9_]{1,40}$/;

const crmBaseFor = (projectId) => CRM_BASES[projectId] || null;
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v) && typeof v.toDate !== "function";

/** A trimmed, capped string from a string, number or boolean; null for anything else or blank. */
function text(v, max = METADATA_MAX_LEN) {
  if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** A document id usable in an orderid and a doc path, or null. */
const docId = (v) => (typeof v === "string" && DOC_ID_RE.test(v.trim()) ? v.trim() : null);

/** An A&H affiliate code, trimmed and upper-cased, or null when it isn't one. */
function normaliseAffiliateCode(raw) {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/**
 * The workshop id in an EiFlix workshop link (…/workshop/<id>…), or null. Anything that can't be part of an id ends it,
 * so a link shared in WhatsApp bold (…/workshop/<id>*) or at the end of a sentence (…/<id>.) still gives the id, as the
 * web's cleanWorkshopLinkId does.
 */
function workshopIdFromUrl(url) {
  if (typeof url !== "string") return null;
  const m = /\/workshop\/([A-Za-z0-9_-]{6,128})(?:[^A-Za-z0-9_-]|$)/.exec(url);
  return m ? m[1] : null;
}

/** An ISO time from an ISO string, epoch seconds or ms, a Date or a Firestore Timestamp; null otherwise. */
function isoOf(v) {
  if (v === undefined || v === null || v === "") return null;
  let d = null;
  if (v instanceof Date) d = v;
  else if (typeof v === "object" && typeof v.toDate === "function") d = v.toDate();
  else if (typeof v === "number") d = new Date(v < 1e12 ? v * 1000 : v);
  else if (typeof v === "string") d = /^\d{9,13}$/.test(v.trim()) ? new Date(Number(v.trim()) < 1e12 ? Number(v.trim()) * 1000 : Number(v.trim())) : new Date(v);
  return d && Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** The [name, value] pairs of a link's query, and of a query inside its #fragment; [] for anything else. */
function queryParamsOf(url) {
  if (typeof url !== "string" || !url) return [];
  try {
    const u = new URL(url);
    const pairs = [...u.searchParams.entries()];
    const q = u.hash.indexOf("?");
    if (q >= 0) pairs.push(...new URLSearchParams(u.hash.slice(q + 1)).entries());
    return pairs;
  } catch (e) {
    return [];
  }
}

/**
 * The affiliate part of a verifyEmailOTPNewUsers request, or null when it carries no valid code.
 * Request fields: affiliatecode, affiliateentryurl, affiliateworkshopid, affiliatecapturedat, `utm` (a map of utm_*
 * keys; `affiliateutm` too) or top-level utm_*, `fbclid` (or `affiliatefbclid`). utm_* and fbclid still missing are
 * read from the entry link. Never throws on odd input; an invalid code is ignored.
 * @returns {{affiliatecode: string, affiliate: object, dropreferredprofile: boolean}|null}
 */
function readAffiliateSignup(data) {
  const d = isPlain(data) ? data : {};
  let code = normaliseAffiliateCode(d.affiliatecode);
  let from = code ? "affiliatecode" : null;
  if (!code && typeof d.refferedprofile === "string" && /^\s*ah-/i.test(d.refferedprofile)) {
    code = normaliseAffiliateCode(d.refferedprofile);
    if (code) from = "refferedprofile";
  }
  if (!code) return null;

  // The link that carried the code: the one the web sends, else the sign-up's complete URL when it holds the code.
  const completeurl = text(d.completeurl, 2048);
  const holdsCode = (url) => !!url && url.toUpperCase().includes(code);
  const entryurl = text(d.affiliateentryurl, 2048) || (holdsCode(completeurl) ? completeurl : null);
  const workshopid = docId(d.affiliateworkshopid) || workshopIdFromUrl(entryurl);

  const utm = {};
  const putUtm = (k, v) => {
    const key = String(k).trim().toLowerCase();
    const val = text(v, 300);
    if (UTM_KEY_RE.test(key) && val && Object.keys(utm).length < 10 && !(key in utm)) utm[key] = val;
  };
  [d.utm, d.affiliateutm].forEach((m) => {
    if (isPlain(m)) Object.entries(m).forEach(([k, v]) => putUtm(/^utm_/i.test(k) ? k : `utm_${k}`, v));
  });
  Object.keys(d).forEach((k) => { if (/^utm_/i.test(k)) putUtm(k, d[k]); });
  const linkParams = queryParamsOf(entryurl);
  linkParams.forEach(([k, v]) => { if (/^utm_/i.test(k)) putUtm(k, v); });
  const linkFbclid = linkParams.find(([k]) => k.toLowerCase() === "fbclid");
  const fbclid = text(d.fbclid, 500) || text(d.affiliatefbclid, 500) || (linkFbclid ? text(linkFbclid[1], 500) : null);

  const affiliate = { code, how: "link", from, entryurl, workshopid, capturedat: isoOf(d.affiliatecapturedat) };
  if (Object.keys(utm).length) affiliate.utm = utm;
  if (fbclid) affiliate.fbclid = fbclid;
  return { affiliatecode: code, affiliate, dropreferredprofile: from === "refferedprofile" };
}

const signupOrderId = (uid, workshopid) => `eiflix-${uid}-${workshopid || "signup"}`;

/** { id, title, price } from a workshopconfiguration doc. price is in rupees, 0 when the workshop isn't paid. */
function workshopInfo(id, data) {
  if (!id || !isPlain(data)) return null;
  const detail = isPlain(data.detailpage) ? data.detailpage : {};
  const title = text(detail.title, 200) || text(data.title, 200) || text(data.name, 200);
  const pm = isPlain(data.paymentmap) ? data.paymentmap : {};
  const amount = Number(pm.amount);
  const price = data.payment === true && Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : 0;
  return { id, title, price };
}

function splitName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return {
    firstname: parts.length ? parts[0].slice(0, 60) : null,
    lastname: parts.length > 1 ? parts.slice(1).join(" ").slice(0, 60) : null,
  };
}

/** "+<country code> <number>" for the CRM, or null. A number written with its own + code keeps it. */
function phoneWithCode(number, countryCode) {
  const raw = text(number, 40);
  if (!raw) return null;
  if (raw.startsWith("+")) {
    const own = raw.replace(/[^\d+ ]/g, "").replace(/\s+/g, " ").trim();
    return own.replace(/\D/g, "").length >= 6 ? own : null;
  }
  const cc = String(countryCode ?? "").replace(/\D/g, "") || "91";
  let digits = raw.replace(/\D/g, "").replace(/^0+/, "");
  // An Indian number typed with its 91 in front of the 10 digits.
  if (cc === "91" && digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  return digits.length >= 6 ? `+${cc} ${digits}` : null;
}

/** The CRM contact fields of a new_user_data doc. */
function contactOf(user) {
  const out = {};
  const email = text(user.email, 254);
  if (email) out.email = email.toLowerCase();
  const { firstname, lastname } = splitName(user.name);
  if (firstname) out.firstname = firstname;
  if (lastname) out.lastname = lastname;
  const phone = phoneWithCode(user.phonenumber, user.countryCode);
  if (phone) out.phone = phone;
  const profileid = docId(user.profileid);
  if (profileid) out.profileid = profileid;
  return out;
}

/**
 * A flat string map of at most METADATA_MAX_KEYS pairs, in the order given (the contract's names come first, so
 * they are never the ones cut). Arrays become "a, b", times become ISO, maps and blanks are left out.
 */
function flatMetadata(pairs) {
  const out = {};
  for (const [k, v] of pairs) {
    if (Object.keys(out).length >= METADATA_MAX_KEYS) break;
    const key = text(k, 100);
    if (!key || key in out) continue;
    let s = null;
    if (Array.isArray(v)) s = v.map((x) => text(x, 100)).filter(Boolean).join(", ") || null;
    else if (v && typeof v === "object" && typeof v.toDate === "function") s = isoOf(v);
    else s = text(v, METADATA_MAX_LEN);
    if (s) out[key] = s.slice(0, METADATA_MAX_LEN);
  }
  return out;
}

const platformOf = (user) => (text(user.platform_name, 60) || DEFAULT_PLATFORM).toLowerCase();

/** The rest of the sign-up doc as metadata pairs: lower-case names, sorted, nothing already sent or reserved. */
function otherSignupFields(user) {
  const skip = new Set(["affiliate", "affiliatecode", "uid", "created", "completeurl", "platform_name"]);
  return Object.keys(user)
    .filter((k) => !skip.has(k))
    .map((k) => [k.toLowerCase(), user[k]])
    .filter(([k, v]) => !METADATA_RESERVED.has(k) && !isPlain(v))
    .sort(([a], [b]) => a.localeCompare(b));
}

/** POST /v1/purchases body for a new sign-up (status "pending", metadata.event "signup"), with or without a code. */
function buildSignupBody({ user, uid, workshop, pipelineid, signedupat }) {
  const a = isPlain(user.affiliate) ? user.affiliate : {};
  const code = normaliseAffiliateCode(user.affiliatecode);
  const amount = workshop ? workshop.price : 0;
  const utm = isPlain(a.utm) ? a.utm : {};
  const metadata = flatMetadata([
    ["event", "signup"],
    ["formname", SIGNUP_FORM],
    ["affiliatecode", code],
    ["affiliatehow", code ? a.how || "link" : null],
    ["eiflixuid", uid],
    ["workshopid", workshop ? workshop.id : null],
    ["entryurl", a.entryurl],
    ["completeurl", user.completeurl],
    ["platform", platformOf(user)],
    ["signedupat", signedupat],
    ...Object.entries(utm),
    ["fbclid", a.fbclid],
    ["affiliatecapturedat", a.capturedat],
    ["affiliateworkshopid", a.workshopid !== (workshop ? workshop.id : null) ? a.workshopid : null],
    ...otherSignupFields(user),
  ]);
  const body = {
    orderid: signupOrderId(uid, workshop ? workshop.id : null),
    status: "pending",
    purchasedat: signedupat,
    items: [{ product: (workshop && workshop.title) || SIGNUP_PRODUCT, productid: workshop ? workshop.id : null, quantity: 1, amount }],
    amount,
    currency: "INR",
    ...contactOf(user),
    pipelineid,
    autocall: false,
    metadata,
  };
  if (Object.keys(utm).length) body.utm = { ...utm };
  return body;
}

/** The payment fields of a workshoppaymentlog doc: amount in rupees, the payment time as ISO. */
function paymentInfo(log, paymentid, fallbackTime) {
  const rupees = Number.isFinite(Number(log.amountRupees)) && log.amountRupees !== null && log.amountRupees !== ""
    ? Number(log.amountRupees)
    : Number(log.amount) / 100;
  const p = isPlain(log.payment) ? log.payment : {};
  return {
    paymentid,
    amount: Number.isFinite(rupees) ? Math.round(rupees * 100) / 100 : null,
    currency: text(log.currency, 3) ? String(log.currency).trim().toUpperCase() : "INR",
    paidat: isoOf(p.created_at) || isoOf(log.createdatiso) || isoOf(log.datetime) || isoOf(fallbackTime),
    razorpayorderid: text(log.orderid, 200),
    method: text(log.method, 60),
    settledsource: text(log.settledsource, 60),
  };
}

/** POST /v1/purchases body for a payment: the sign-up's orderid for that workshop, status "paid". */
function buildPaymentBody({ user, uid, workshop, payment, pipelineid }) {
  const a = isPlain(user.affiliate) ? user.affiliate : {};
  const metadata = flatMetadata([
    ["event", "payment"],
    ["affiliatecode", normaliseAffiliateCode(user.affiliatecode)],
    ["affiliatehow", a.how || "link"],
    ["eiflixuid", uid],
    ["workshopid", workshop.id],
    ["platform", platformOf(user)],
    ["paidat", payment.paidat],
    ["razorpayorderid", payment.razorpayorderid],
    ["paymentmethod", payment.method],
    ["settledsource", payment.settledsource],
  ]);
  const amount = payment.amount === null ? workshop.price : payment.amount;
  return {
    orderid: signupOrderId(uid, workshop.id),
    status: "paid",
    paymentid: payment.paymentid,
    paymentgateway: "razorpay",
    purchasedat: payment.paidat,
    items: [{ product: workshop.title || SIGNUP_PRODUCT, productid: workshop.id, quantity: 1, amount }],
    amount,
    currency: payment.currency,
    // Contact + pipeline only matter when the sign-up never reached the CRM (an update keeps the first contact).
    ...contactOf(user),
    pipelineid,
    autocall: false,
    metadata,
  };
}

/**
 * What a CRM answer means: sent; `retryable` (passing: tried again now and redelivered); `awaitingfix` (only a fix on
 * our side ends it - the key, its scope, crmApi not deployed, the pipeline id: redelivered, not tried again now); or
 * a final failure.
 */
function outcomeOf(status, data) {
  const d = isPlain(data) ? data : {};
  if (status >= 200 && status < 300) return { ok: true, retryable: false, awaitingfix: false, httpstatus: status, data: d, error: null, fields: null, requestid: d.requestid || null };
  const err = isPlain(d.error) ? d.error : {};
  const fields = isPlain(err.fields) ? err.fields : null;
  const error = [text(err.code, 60) || `http ${status}`, text(err.message, 300), fields ? JSON.stringify(fields) : null]
    .filter(Boolean).join(": ").slice(0, 1000);
  const awaitingfix = FIX_STATUSES.has(status) || (status === 400 && !!fields && Object.keys(fields).some((f) => /^pipeline/i.test(f)));
  return { ok: false, retryable: status >= 500 || RETRY_STATUSES.has(status), awaitingfix, httpstatus: status, data: d, error, fields, requestid: d.requestid || null };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function postOnce(post, base, key, body) {
  try {
    const res = await post(`${base}/v1/purchases`, body, {
      headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
      timeout: REQUEST_TIMEOUT_MS,
      validateStatus: () => true,
    });
    return outcomeOf(res.status, res.data);
  } catch (e) {
    return { ok: false, retryable: true, awaitingfix: false, httpstatus: null, data: null, error: `network: ${[e.code, e.message].filter(Boolean).join(" ")}`.slice(0, 1000), fields: null, requestid: null };
  }
}

/** Up to 3 tries on a retryable answer; a 400 that names the phone is sent once more without it. */
async function sendToCrm(base, key, body, { post = axios.post, sleep = defaultSleep, delays = ATTEMPT_DELAYS_MS } = {}) {
  let r = null;
  let attempts = 0;
  for (const wait of delays) {
    if (wait) await sleep(wait);
    attempts++;
    r = await postOnce(post, base, key, body);
    if (!r.retryable) break;
  }
  const phoneRejected = r.httpstatus === 400 && r.fields && Object.keys(r.fields).some((f) => /^(phone|mobile|phones)/.test(f));
  if (phoneRejected && body.phone) {
    const { phone, ...rest } = body;
    attempts++;
    r = await postOnce(post, base, key, rest);
    return { ...r, attempts, phonedropped: true };
  }
  return { ...r, attempts, phonedropped: false };
}

/** The outcome kept on the user doc. */
function crmRecord(orderid, r, { final = false } = {}) {
  const d = r.data || {};
  return {
    status: r.ok ? "sent" : ((r.retryable || r.awaitingfix) && !final ? "retrying" : "failed"),
    orderid,
    purchaseid: d.purchaseid || null,
    result: d.result || null,
    personid: d.personid || null,
    leadid: d.leadid || null,
    httpstatus: r.httpstatus,
    requestid: r.requestid || null,
    error: r.error || null,
    attempts: r.attempts || 0,
    phonedropped: !!r.phonedropped,
    at: FieldValue.serverTimestamp(),
  };
}

/** The affiliate's email in the CRM's answer to a sign-up, lower-case, or null. */
function affiliateEmailOf(r) {
  const a = r.ok && isPlain(r.data) && isPlain(r.data.affiliate) ? r.data.affiliate : {};
  const email = text(a.email, 254);
  return email && email.includes("@") ? email.toLowerCase() : null;
}

/** The affiliate's profile id in that answer, when it is a participant here; null otherwise. Never throws. */
async function affiliateProfileidOf(db, r) {
  const a = r.ok && isPlain(r.data) && isPlain(r.data.affiliate) ? r.data.affiliate : {};
  const profileid = docId(a.profileid);
  if (!profileid) return null;
  try {
    return (await db.collection(PARTICIPANTS).doc(profileid).get()).exists ? profileid : null;
  } catch (e) {
    console.warn(`eiflixAffiliateSignupToCrm: affiliate profile id ${profileid} not checked, not saved: ${e.message}`);
    return null;
  }
}

const note = (status, orderid, error) => ({ status, orderid: orderid || null, error, at: FieldValue.serverTimestamp() });

const eventAgeMs = (event, now) => {
  const t = Date.parse(event && event.time);
  return Number.isFinite(t) ? now.getTime() - t : 0;
};

async function loadConfig(db) {
  const snap = await db.doc(CONFIG_DOC).get();
  const d = snap.exists ? snap.data() || {} : {};
  return { enabled: d.enabled === true, pipelineid: text(d.pipelineid, 200), newuserspipelineid: text(d.newuserspipelineid, 200) };
}

const configProblem = (config) => (!config.enabled ? `${CONFIG_DOC} is missing or not enabled` : (!config.pipelineid ? `${CONFIG_DOC} has no pipelineid` : null));

/**
 * A sign-up's pipeline (2026-12-18): affiliate sign-ups go to `pipelineid` ("EiFlix affiliate sign-ups"), every other to
 * `newuserspipelineid` ("EiFlix New Users"). `problem` says why it can't be sent; there is no fallback to the other one.
 */
function signupPipeline(config, affiliate) {
  if (!config.enabled) return { pipelineid: null, problem: `${CONFIG_DOC} is missing or not enabled` };
  const field = affiliate ? "pipelineid" : "newuserspipelineid";
  const pipelineid = config[field];
  return { pipelineid, problem: pipelineid ? null : `${CONFIG_DOC} has no ${field}` };
}

async function loadWorkshop(db, id) {
  if (!id) return null;
  const snap = await db.collection(WORKSHOPS).doc(id).get();
  return snap.exists ? workshopInfo(id, snap.data()) : null;
}

/**
 * Save the CRM outcome; a retryable failure throws afterwards so Cloud Functions retries the event. `final` (the
 * resend script, where nothing redelivers) records it `failed` instead.
 */
async function finish(ref, patch, orderid, r, event, now, label, final = false) {
  final = final || eventAgeMs(event, now) > MAX_RETRY_AGE_MS;
  const rec = crmRecord(orderid, r, { final });
  await ref.set(patch(rec), { merge: true });
  console.log(`${label}: ${orderid} → ${rec.status}`, { httpstatus: rec.httpstatus, purchaseid: rec.purchaseid, requestid: rec.requestid, error: rec.error, attempts: rec.attempts });
  if (rec.status === "retrying") throw new Error(`${label}: CRM not reached for ${orderid} (${rec.error}); the event will be retried`);
  return rec;
}

/**
 * A Firestore value as JSON: a Timestamp or Date as ISO, a DocumentReference as its path, maps and lists the same way.
 * undefined for anything else, so it is left out.
 */
function jsonValue(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date || (v && typeof v.toDate === "function")) return isoOf(v);
  if (v && typeof v === "object" && typeof v.path === "string" && typeof v.get === "function") return v.path;
  if (Array.isArray(v)) return v.map(jsonValue).filter((x) => x !== undefined);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const j = jsonValue(x);
      if (j !== undefined) out[k] = j;
    }
    return out;
  }
  return undefined;
}

/**
 * `eiflixmetadata`: the new_user_data doc as JSON, without this module's own bookkeeping (`crm`, and `crm`,
 * `crmpayments`, `email`, `profileid` in `affiliate`), so the resend script, which sends the doc as it is now, never
 * passes on an earlier failure. The CRM keeps it on the person and the lead, once.
 */
function eiflixMetadataOf(doc) {
  if (!isPlain(doc)) return null;
  const { crm: _crm, affiliate, ...rest } = doc;
  const out = jsonValue(rest);
  if (isPlain(affiliate)) {
    const { crm: _c, crmpayments: _p, email: _e, profileid: _i, ...a } = affiliate;
    if (Object.keys(a).length) out.affiliate = jsonValue(a);
  }
  return out;
}

/**
 * new_user_data created → the CRM sign-up order, for every sign-up. `deps` = { db, base, key, now, post?, sleep?,
 * delays?, final? } (`final`: a failure is recorded `failed` at once, never thrown for a retry - the resend script).
 * The outcome goes to `affiliate.crm` for an affiliate sign-up and to `crm` for any other.
 * @returns {Promise<{outcome: string, affiliate?: boolean, body?: object, record?: object}>}
 */
async function handleSignup(event, deps) {
  const { db, base, now } = deps;
  const label = "eiflixAffiliateSignupToCrm";
  const snap = event.data;
  if (!snap) return { outcome: "no_data" };
  const created = snap.data() || {};
  const affiliate = !!normaliseAffiliateCode(created.affiliatecode);
  const where = (x) => (affiliate ? { affiliate: x } : x);
  if (!base) {
    console.log(`${label}: project ${process.env.GCLOUD_PROJECT} has no CRM; not sent`, snap.id);
    return { outcome: "no_crm", affiliate };
  }
  const ref = snap.ref;
  const config = await loadConfig(db);
  const { pipelineid, problem } = signupPipeline(config, affiliate);
  if (problem) {
    console.log(`${label}: ${problem}; sign-up ${snap.id} not sent`);
    await ref.set(where({ crm: note("off", null, problem) }), { merge: true });
    return { outcome: "off", affiliate };
  }
  // Read again: a retried event must not resend what was sent, nor move an order the payment already made paid
  // back to pending.
  const fresh = await ref.get();
  const user = fresh.exists ? fresh.data() || {} : created;
  const uid = docId(user.uid);
  if (!uid) {
    await ref.set(where({ crm: note("failed", null, "the user doc has no uid") }), { merge: true });
    return { outcome: "no_uid", affiliate };
  }
  const a = isPlain(user.affiliate) ? user.affiliate : {};
  // The workshop the sign-up came for: the affiliate link's (as before: no other fallback for an affiliate sign-up),
  // else, for a sign-up without a code, the link that opened EiFlix.
  const workshop = await loadWorkshop(db, docId(a.workshopid) || (affiliate ? null : workshopIdFromUrl(user.completeurl)));
  const orderid = signupOrderId(uid, workshop ? workshop.id : null);
  const sent = affiliate ? a.crm : user.crm;
  if (isPlain(sent) && sent.status === "sent" && sent.orderid === orderid) return { outcome: "already_sent", affiliate };
  const paid = affiliate && isPlain(a.crmpayments) && Object.values(a.crmpayments).some((p) => isPlain(p) && p.status === "sent" && p.orderid === orderid);
  if (paid) {
    await ref.set(where({ crm: note("skipped", orderid, "the payment for this order was sent first") }), { merge: true });
    return { outcome: "paid_first", affiliate };
  }
  if (!deps.key) {
    await ref.set(where({ crm: note("failed", orderid, "SALESCRM_EIFLIX_KEY is empty") }), { merge: true });
    return { outcome: "no_key", affiliate };
  }
  const body = {
    ...buildSignupBody({ user, uid, workshop, pipelineid, signedupat: isoOf(user.created) || isoOf(event.time) || now.toISOString() }),
    eiflixmetadata: eiflixMetadataOf(created),
  };
  const r = await sendToCrm(base, deps.key, body, deps);
  const email = affiliate ? affiliateEmailOf(r) : null;
  const profileid = affiliate ? await affiliateProfileidOf(db, r) : null;
  const record = await finish(ref, (rec) => where({ ...(email ? { email } : {}), ...(profileid ? { profileid } : {}), crm: rec }), orderid, r, event, now, label, deps.final === true);
  return { outcome: r.ok ? "sent" : "failed", affiliate, body, record };
}

/**
 * A new affiliate sign-up → Customer.io, like workshopenrolledwatti. The webhook URL lives in
 * `classify/eiflixcustomerio.affiliatesegment`; when it's missing or blank we skip. The user doc is read again for the
 * affiliate's email and profile id the CRM step just saved; the profile id is sent as the affiliate's name
 * (`participant metadata`). What isn't known is sent as "". Failures are logged, never thrown: no retry, no repeat.
 */
async function notifyAffiliateSegment(snap, { db, post = axios.post }) {
  const label = "eiflixAffiliateSignupToCrm";
  try {
    const customerioSnap = await db.collection("classify").doc("eiflixcustomerio").get();
    const customerioUrl = customerioSnap.exists ? customerioSnap.data().affiliatesegment : null;
    if (typeof customerioUrl !== "string" || customerioUrl.trim() === "") {
      console.log(`${label}: customer.io affiliatesegment URL not configured, skipping.`);
      return;
    }
    const fresh = await snap.ref.get();
    const user = (fresh.exists ? fresh.data() : snap.data()) || {};
    const affiliate = isPlain(user.affiliate) ? user.affiliate : {};
    const profileid = docId(affiliate.profileid);
    const participant = profileid ? await db.collection(PARTICIPANTS).doc(profileid).get() : null;
    const countrycode = String(user.countryCode || "+91").replace(/\+/g, "").trim();
    await post(customerioUrl.trim(), {
      name: user.name || "",
      email: user.email || "",
      phone: user.phonenumber ? `+${countrycode}${String(user.phonenumber).trim()}` : "",
      affiliatecode: user.affiliatecode || "",
      affiliateemail: affiliate.email || "",
      affiliatename: (participant && participant.exists && participant.data().name) || "",
    }, { timeout: REQUEST_TIMEOUT_MS });
    console.log(`${label}: customer.io notified for ${snap.id}`);
  } catch (error) {
    console.error(`${label}: customer.io notify failed for ${snap.id}`, error.response?.data || error.message);
  }
}

/** A profile id's name: `participant metadata`, else `new_user_data` (a referrer who signed up on the web). "" if none. */
async function nameOfProfile(db, profileid) {
  const id = docId(profileid);
  if (!id) return "";
  const pm = await db.collection(PARTICIPANTS).doc(id).get();
  if (pm.exists && text(pm.data().name, 200)) return text(pm.data().name, 200);
  const nu = await db.collection(NEW_USERS).doc(id).get();
  return (nu.exists && text(nu.data().name, 200)) || "";
}

/** The `referralsegment` body for a sign-up without a code: the contact, and who referred them on EiFlix. */
async function referralSegmentBody(db, user) {
  const countrycode = String(user.countryCode || "+91").replace(/\+/g, "").trim();
  return {
    name: user.name || "",
    email: user.email || "",
    phone: user.phonenumber ? `+${countrycode}${String(user.phonenumber).trim()}` : "",
    referredby: await nameOfProfile(db, user.refferedprofile),
  };
}

/**
 * A new sign-up WITHOUT an affiliate code → Customer.io (2026-12-18), as notifyAffiliateSegment: the URL in
 * `classify/eiflixcustomerio.referralsegment` (missing or blank: skipped). Failures are logged, never thrown.
 */
async function notifyReferralSegment(snap, { db, post = axios.post }) {
  const label = "eiflixAffiliateSignupToCrm";
  try {
    const customerioSnap = await db.collection("classify").doc("eiflixcustomerio").get();
    const customerioUrl = customerioSnap.exists ? customerioSnap.data().referralsegment : null;
    if (typeof customerioUrl !== "string" || customerioUrl.trim() === "") {
      console.log(`${label}: customer.io referralsegment URL not configured, skipping.`);
      return;
    }
    const fresh = await snap.ref.get();
    const user = (fresh.exists ? fresh.data() : snap.data()) || {};
    await post(customerioUrl.trim(), await referralSegmentBody(db, user), { timeout: REQUEST_TIMEOUT_MS });
    console.log(`${label}: customer.io referralsegment notified for ${snap.id}`);
  } catch (error) {
    console.error(`${label}: customer.io referralsegment notify failed for ${snap.id}`, error.response?.data || error.message);
  }
}

/**
 * The trigger: the CRM sign-up, then Customer.io: `affiliatesegment` for an affiliate sign-up, `referralsegment` for any
 * other. A CRM retry throws before Customer.io, and a redelivered event that was already done is `already_sent`, so
 * Customer.io hears of a sign-up once. The resend script calls handleSignup only.
 */
async function signupThenSegment(event, deps) {
  const result = await handleSignup(event, deps);
  if (["no_data", "already_sent"].includes(result.outcome)) return result;
  if (result.affiliate) await notifyAffiliateSegment(event.data, deps);
  else await notifyReferralSegment(event.data, deps);
  return result;
}

/** The affiliate's new_user_data doc for a payment: by profile id, else by uid. null when it has no code. */
async function findAffiliateUser(db, profileid, uid) {
  if (profileid) {
    const snap = await db.collection(NEW_USERS).doc(profileid).get();
    if (snap.exists) return normaliseAffiliateCode(snap.get("affiliatecode")) ? snap : null;
  }
  if (!uid) return null;
  const q = await db.collection(NEW_USERS).where("uid", "==", uid).limit(1).get();
  const hit = q.empty ? null : q.docs[0];
  return hit && normaliseAffiliateCode(hit.get("affiliatecode")) ? hit : null;
}

/**
 * workshoppaymentlog created → the same order, paid. `deps` as handleSignup.
 * @returns {Promise<{outcome: string, body?: object, record?: object}>}
 */
async function handlePayment(event, deps) {
  const { db, base, now } = deps;
  const label = "eiflixAffiliatePaymentToCrm";
  const snap = event.data;
  if (!snap) return { outcome: "no_data" };
  const log = snap.data() || {};
  if (log.status && log.status !== "captured") return { outcome: "not_captured" };
  const userSnap = await findAffiliateUser(db, docId(log.profileid), docId(log.uid));
  if (!userSnap) return { outcome: "no_affiliate" };
  if (!base) {
    console.log(`${label}: project ${process.env.GCLOUD_PROJECT} has no CRM; not sent`, snap.id);
    return { outcome: "no_crm" };
  }
  const paymentid = text(log.paymentid, 200) || snap.id;
  const slot = paymentid.replace(/[^A-Za-z0-9_-]/g, "_");
  const record = (rec) => ({ crmpayments: { [slot]: rec } });
  const ref = userSnap.ref;
  const config = await loadConfig(db);
  const problem = configProblem(config);
  if (problem) {
    console.log(`${label}: ${problem}; payment ${paymentid} not sent`);
    await ref.set({ affiliate: record(note("off", null, problem)) }, { merge: true });
    return { outcome: "off" };
  }
  const user = userSnap.data() || {};
  const uid = docId(user.uid) || docId(log.uid);
  const workshopid = log.workshopref && typeof log.workshopref === "object" ? docId(log.workshopref.id) : docId(log.workshopid);
  const workshop = (await loadWorkshop(db, workshopid)) || (workshopid ? { id: workshopid, title: null, price: 0 } : null);
  if (!uid || !workshop) {
    await ref.set({ affiliate: record(note("failed", null, !uid ? "no uid" : "the payment has no workshop")) }, { merge: true });
    return { outcome: "incomplete" };
  }
  const orderid = signupOrderId(uid, workshop.id);
  const a = isPlain(user.affiliate) ? user.affiliate : {};
  const prev = isPlain(a.crmpayments) ? a.crmpayments[slot] : null;
  if (isPlain(prev) && prev.status === "sent") return { outcome: "already_sent" };
  if (!deps.key) {
    await ref.set({ affiliate: record(note("failed", orderid, "SALESCRM_EIFLIX_KEY is empty")) }, { merge: true });
    return { outcome: "no_key" };
  }
  const payment = paymentInfo(log, paymentid, event.time);
  const body = buildPaymentBody({ user, uid, workshop, payment, pipelineid: config.pipelineid });
  const r = await sendToCrm(base, deps.key, body, deps);
  const saved = await finish(ref, (rec) => ({ affiliate: record(rec) }), orderid, r, event, now, label, deps.final === true);
  return { outcome: r.ok ? "sent" : "failed", body, record: saved };
}

/** Cloud Functions' deps: this project's CRM, the key only when there is one. */
const liveDeps = () => {
  const base = crmBaseFor(process.env.GCLOUD_PROJECT);
  return { db: admin.firestore(), base, key: base ? CRM_KEY.value() : null, now: new Date() };
};

/** Run a handler; any error is retried by Cloud Functions while the event is younger than MAX_RETRY_AGE_MS. */
async function runWithRetry(label, handler, event) {
  try {
    await handler(event, liveDeps());
  } catch (e) {
    if (eventAgeMs(event, new Date()) > MAX_RETRY_AGE_MS) {
      console.error(`${label}: giving up on event ${event.id} after ${MAX_RETRY_AGE_MS / 3600000} h`, e);
      return;
    }
    throw e;
  }
}

exports.eiflixAffiliateSignupToCrm = onDocumentCreated(
  { document: "new_user_data/{docid}", secrets: [CRM_KEY], retry: true, timeoutSeconds: 120, memory: "256MiB", maxInstances: 10 },
  (event) => runWithRetry("eiflixAffiliateSignupToCrm", signupThenSegment, event),
);

exports.eiflixAffiliatePaymentToCrm = onDocumentCreated(
  { document: "workshoppaymentlog/{paymentid}", secrets: [CRM_KEY], retry: true, timeoutSeconds: 120, memory: "256MiB", maxInstances: 10 },
  (event) => runWithRetry("eiflixAffiliatePaymentToCrm", handlePayment, event),
);

exports.readAffiliateSignup = readAffiliateSignup;
exports._ = {
  CODE_RE, MAX_RETRY_AGE_MS, NEW_USERS, normaliseAffiliateCode, workshopIdFromUrl, isoOf, queryParamsOf, readAffiliateSignup, signupOrderId,
  workshopInfo, splitName, phoneWithCode, contactOf, flatMetadata, buildSignupBody, paymentInfo, buildPaymentBody,
  outcomeOf, sendToCrm, crmRecord, crmBaseFor, handleSignup, handlePayment,
  notifyAffiliateSegment, notifyReferralSegment, referralSegmentBody, nameOfProfile, signupThenSegment, jsonValue,
  eiflixMetadataOf, signupPipeline,
};
