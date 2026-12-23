#!/usr/bin/env node
/**
 * Send again the EiFlix affiliate sign-ups (and their payments) that never reached SalesCRM (2026-12-02), and
 * (2026-12-18) the sign-ups WITHOUT a code whose outcome the trigger recorded under `crm` as not sent.
 * A resent sign-up's eiflixmetadata is the doc as it is now (Firestore keeps no earlier version).
 *
 * eiflixAffiliateSignupToCrm / eiflixAffiliatePaymentToCrm record their outcome on the new_user_data doc:
 * `affiliate.crm` (the sign-up) and `affiliate.crmpayments.<paymentid>` (each payment). A send stays undone when the
 * key, its scope or the pipeline id was wrong for longer than the triggers retry (6 h), when classify/eiflixcrm was
 * off, or when the trigger never ran. This finds every new_user_data doc with an affiliate code whose sign-up is not
 * `sent` / `skipped`, or that has a payment not `sent`, and sends it again through the triggers' own handlers: the
 * sign-up first, then each payment. The CRM keeps one order per orderid, so a resend never makes a second order, and
 * a late sign-up never pulls a paid order back to pending (checked here and in the CRM).
 *
 * Dry run by default: lists what it would send, sends nothing, writes nothing. --send sends and records the outcome on
 * the doc as the triggers do (a failure is recorded `failed`; run it again after the next fix).
 *
 *   gcloud auth application-default login
 *   node scripts/eiflix-affiliate-resend.js --project starlabs-test [--since 2026-12-02T00:00:00Z] [--doc <id> ...]
 *   SALESCRM_EIFLIX_KEY="$(gcloud secrets versions access latest --secret SALESCRM_EIFLIX_KEY --project starlabs-test)" \
 *     node scripts/eiflix-affiliate-resend.js --project starlabs-test --send
 *
 * Only starlabs-test and fir-sample-aae4a have a CRM. --send on fir-sample-aae4a asks you to type PROD (FORCE=1 skips).
 *
 * --never-sent (2026-12-18): EVERY new_user_data user whose sign-up never reached the CRM (no `crm`, no `affiliate.crm`):
 * the users from before every sign-up was sent. Each goes through handleSignup like a new sign-up: affiliate users to
 * `pipelineid`, the rest to `newuserspipelineid`, with eiflixmetadata (the doc as it is now), no Slack for non-affiliates,
 * no AI call. Oldest first. With it:
 *   --limit N         send (or list) at most N, e.g. a small first batch
 *   --skip-moved      leave out users moved to profile_data (`movedtoexist: true`)
 *   --skip-inactive   leave out deleted, blocked or disabled accounts (`accountdeleted`, `block`, `enable` not true)
 *   --concurrency N   sends at once (default 4, at most 10)
 * A dry run prints counts; --verbose prints a row per user.
 */
const path = require("path");
const process = require("process");
const { createRequire } = require("module");
const { _: M } = require("../functions/components/eiflix-affiliate-crm");

const PAYMENT_LOGS = "workshoppaymentlog";
const SIGNUP_DONE = new Set(["sent", "skipped"]);
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * What is still to send for one new_user_data doc: { signup, payments: [slot] }, or null when nothing is.
 * `neverSent`: also a user without a code whose sign-up was never tried (no `crm`).
 */
function workOf(data, { neverSent = false } = {}) {
  const u = isPlain(data) ? data : {};
  // No code: a sign-up the trigger already tried (its `crm` says so), or with --never-sent one it never saw.
  if (!M.normaliseAffiliateCode(u.affiliatecode)) {
    if (isPlain(u.crm)) return SIGNUP_DONE.has(u.crm.status) ? null : { signup: true, payments: [] };
    return neverSent ? { signup: true, payments: [] } : null;
  }
  const a = isPlain(u.affiliate) ? u.affiliate : {};
  const signup = !(isPlain(a.crm) && SIGNUP_DONE.has(a.crm.status));
  const pays = isPlain(a.crmpayments) ? a.crmpayments : {};
  const payments = Object.keys(pays).filter((slot) => !(isPlain(pays[slot]) && pays[slot].status === "sent")).sort();
  return signup || payments.length ? { signup, payments } : null;
}

/** The trigger event for a doc: its own create time, so a time the handler falls back to is the real one. */
function eventFor(snap, now) {
  const created = snap.createTime && typeof snap.createTime.toDate === "function" ? snap.createTime.toDate() : now;
  return { id: `resend-${snap.id}`, time: created.toISOString(), data: snap };
}

const was = (rec) => (isPlain(rec)
  ? [rec.status, rec.httpstatus, rec.error].filter((x) => x !== null && x !== undefined && x !== "").join(" ")
  : "never sent");

async function runOne(fn) {
  try {
    const r = await fn();
    return r.record ? `${r.outcome} (${was(r.record)})` : r.outcome;
  } catch (e) {
    return `error: ${e.message}`;
  }
}

/** Why a user is left out by --skip-moved / --skip-inactive, or null. */
function skipReason(u, { skipMoved = false, skipInactive = false } = {}) {
  if (skipMoved && u.movedtoexist === true) return "moved";
  if (skipInactive && (u.accountdeleted === true || u.block === true || u.enable !== true)) return "inactive";
  return null;
}

/**
 * Resend what is still undone in `snaps` (new_user_data snapshots). `deps` = handleSignup's deps; `final: true` is
 * set here. Oldest first, at most `limit`, `concurrency` at once.
 * Returns one row per doc with work: { docid, code, signup, payments: { slot: result } }.
 */
async function resend(snaps, deps, { send = false, since = null, neverSent = false, limit = null, skipMoved = false, skipInactive = false, concurrency = 1 } = {}) {
  const d = { ...deps, final: true };
  const picked = [];
  for (const snap of snaps) {
    const u = snap.data() || {};
    const work = workOf(u, { neverSent });
    if (!work) continue;
    if (since) {
      const t = Date.parse(M.isoOf(u.created) || "");
      if (!Number.isFinite(t) || t < since.getTime()) continue;
    }
    if (skipReason(u, { skipMoved, skipInactive })) continue;
    picked.push({ snap, u, work });
  }
  // Oldest first, so a batch run with --limit goes in sign-up order.
  const createdMs = (u) => { const t = Date.parse(M.isoOf(u.created) || ""); return Number.isFinite(t) ? t : 0; };
  picked.sort((a, b) => createdMs(a.u) - createdMs(b.u));
  const todo = limit ? picked.slice(0, limit) : picked;
  const rows = new Array(todo.length);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const i = next++;
      rows[i] = await resendOne(todo[i], d, send);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, 10)) }, worker));
  return rows;
}

/** Send (or, dry, describe) what is undone for one user. */
async function resendOne({ snap, u, work }, d, send) {
  const a = isPlain(u.affiliate) ? u.affiliate : {};
  const pays = isPlain(a.crmpayments) ? a.crmpayments : {};
  const coded = !!M.normaliseAffiliateCode(u.affiliatecode);
  const row = { docid: snap.id, code: u.affiliatecode || "(none)", signup: null, payments: {} };
  if (work.signup) {
    row.signup = send ? await runOne(() => M.handleSignup(eventFor(snap, d.now), d)) : `would send (now: ${was(coded ? a.crm : u.crm)})`;
  }
  for (const slot of work.payments) {
    if (!send) {
      row.payments[slot] = `would send (now: ${was(pays[slot])})`;
      continue;
    }
    const log = await d.db.collection(PAYMENT_LOGS).doc(slot).get();
    row.payments[slot] = log.exists
      ? await runOne(() => M.handlePayment(eventFor(log, d.now), d))
      : `no ${PAYMENT_LOGS}/${slot}`;
  }
  return row;
}

/**
 * The new_user_data docs to look at: the ones named; with `neverSent` every doc (workOf picks); else every doc whose
 * affiliatecode starts with "AH-" plus the ones recorded as not sent.
 */
async function listCandidates(db, docids = [], { neverSent = false } = {}) {
  if (neverSent && !docids.length) return (await db.collection(M.NEW_USERS).get()).docs;
  if (docids.length) {
    const snaps = await Promise.all(docids.map((id) => db.collection(M.NEW_USERS).doc(id).get()));
    return snaps.filter((s) => s.exists);
  }
  // "AH-" <= code < "AH." ('.' follows '-'): every affiliate code, on the field's automatic index.
  const q = await db.collection(M.NEW_USERS).where("affiliatecode", ">=", "AH-").where("affiliatecode", "<", "AH.").get();
  // Sign-ups without a code that the trigger recorded as not sent (2026-12-18).
  const p = await db.collection(M.NEW_USERS).where("crm.status", "in", ["failed", "off", "retrying"]).get();
  const byId = new Map([...q.docs, ...p.docs].map((s) => [s.id, s]));
  return [...byId.values()];
}

function parseArgs(argv) {
  const out = { project: null, send: false, since: null, docs: [], neverSent: false, limit: null, skipMoved: false, skipInactive: false, concurrency: 4, verbose: false };
  const whole = (v, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name} needs a whole number from 1`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--send") out.send = true;
    else if (a === "--never-sent") out.neverSent = true;
    else if (a === "--skip-moved") out.skipMoved = true;
    else if (a === "--skip-inactive") out.skipInactive = true;
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--limit") out.limit = whole(argv[++i], "--limit");
    else if (a === "--concurrency") out.concurrency = whole(argv[++i], "--concurrency");
    else if (a === "--project") out.project = argv[++i] || null;
    else if (a === "--doc") out.docs.push(argv[++i]);
    else if (a === "--since") {
      out.since = new Date(argv[++i]);
      if (!Number.isFinite(out.since.getTime())) throw new Error("--since needs an ISO time");
    } else throw new Error(`unknown argument ${a}`);
  }
  if (out.docs.some((id) => !id)) throw new Error("--doc needs a new_user_data id");
  return out;
}

function confirmProduction() {
  const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve, reject) => rl.question(
    "About to send to the PRODUCTION CRM (fir-sample-aae4a -> salesleadcrm). Type PROD to continue: ",
    (answer) => { rl.close(); answer.trim() === "PROD" ? resolve() : reject(new Error("aborted")); },
  ));
}

async function main(argv) {
  const args = parseArgs(argv);
  const base = M.crmBaseFor(args.project);
  if (!base) throw new Error(`--project must be starlabs-test or fir-sample-aae4a (got ${args.project || "none"})`);
  const key = String(process.env.SALESCRM_EIFLIX_KEY || "").trim();
  if (args.send && !key) throw new Error("--send needs SALESCRM_EIFLIX_KEY in the environment");
  if (args.send && args.project === "fir-sample-aae4a" && process.env.FORCE !== "1") await confirmProduction();

  // firebase-admin lives in functions/node_modules; the module above loads it from there too.
  const admin = createRequire(path.join(__dirname, "../functions/package.json"))("firebase-admin");
  if (!admin.apps.length) admin.initializeApp({ projectId: args.project });
  const db = admin.firestore();
  const snaps = await listCandidates(db, args.docs, { neverSent: args.neverSent });
  const opts = { send: args.send, since: args.since, neverSent: args.neverSent, limit: args.limit, skipMoved: args.skipMoved, skipInactive: args.skipInactive, concurrency: args.concurrency };
  const rows = await resend(snaps, { db, base, key, now: new Date() }, opts);
  if (args.verbose || rows.length <= 50) rows.forEach((r) => console.log(JSON.stringify(r)));
  console.log(JSON.stringify(summary(snaps, rows, opts)));
  console.log(`${rows.length} of ${snaps.length} sign-up(s) ${args.send ? "resent" : "to resend (dry run; add --send)"}`);
}

/** Counts for the run: what was picked (affiliate or not, moved, inactive) and, with --send, the outcomes. */
function summary(snaps, rows, opts) {
  const byId = new Map(snaps.map((s) => [s.id, s.data() || {}]));
  const count = (f) => rows.filter(f).length;
  const users = rows.map((r) => byId.get(r.docid) || {});
  const out = {
    users: rows.length,
    affiliate: users.filter((u) => M.normaliseAffiliateCode(u.affiliatecode)).length,
    moved: users.filter((u) => u.movedtoexist === true).length,
    inactive: users.filter((u) => skipReason(u, { skipInactive: true })).length,
  };
  if (opts.send) {
    out.sent = count((r) => /^sent/.test(String(r.signup)));
    out.notsent = count((r) => r.signup && !/^sent/.test(String(r.signup)));
  }
  return out;
}

module.exports = { workOf, eventFor, resend, listCandidates, parseArgs, skipReason, summary };

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`eiflix-affiliate-resend: ${e.message}`);
    process.exit(1);
  });
}
