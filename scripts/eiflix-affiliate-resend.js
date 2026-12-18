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
 */
const path = require("path");
const process = require("process");
const { createRequire } = require("module");
const { _: M } = require("../functions/components/eiflix-affiliate-crm");

const PAYMENT_LOGS = "workshoppaymentlog";
const SIGNUP_DONE = new Set(["sent", "skipped"]);
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** What is still to send for one new_user_data doc: { signup, payments: [slot] }, or null when nothing is. */
function workOf(data) {
  const u = isPlain(data) ? data : {};
  // No code: only a sign-up the trigger already tried (its `crm` says so), never older users it never saw.
  if (!M.normaliseAffiliateCode(u.affiliatecode)) return isPlain(u.crm) && !SIGNUP_DONE.has(u.crm.status) ? { signup: true, payments: [] } : null;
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

/**
 * Resend what is still undone in `snaps` (new_user_data snapshots). `deps` = handleSignup's deps; `final: true` is
 * set here. Returns one row per doc with work: { docid, code, signup, payments: { slot: result } }.
 */
async function resend(snaps, deps, { send = false, since = null } = {}) {
  const d = { ...deps, final: true };
  const rows = [];
  for (const snap of snaps) {
    const u = snap.data() || {};
    const work = workOf(u);
    if (!work) continue;
    if (since) {
      const t = Date.parse(M.isoOf(u.created) || "");
      if (!Number.isFinite(t) || t < since.getTime()) continue;
    }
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
    rows.push(row);
  }
  return rows;
}

/** The new_user_data docs to look at: the ones named, else every doc whose affiliatecode starts with "AH-". */
async function listCandidates(db, docids = []) {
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
  const out = { project: null, send: false, since: null, docs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--send") out.send = true;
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
  const snaps = await listCandidates(db, args.docs);
  const rows = await resend(snaps, { db, base, key, now: new Date() }, { send: args.send, since: args.since });
  rows.forEach((r) => console.log(JSON.stringify(r)));
  console.log(`${rows.length} of ${snaps.length} sign-up(s) ${args.send ? "resent" : "to resend (dry run; add --send)"}`);
}

module.exports = { workOf, eventFor, resend, listCandidates, parseArgs };

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`eiflix-affiliate-resend: ${e.message}`);
    process.exit(1);
  });
}
