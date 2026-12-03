/**
 * finance — purchases (with GST split and purchase status), payments, EMI plan, balance and next due.
 *
 * Source order (operator, 2026-11-23): the Watson HTTP endpoint (../watsonApi.js — Watson serves the data) ->
 * participant metadata when it is not configured or fails. finance no longer reads the Watson Firestore directly
 * (loadRaw / findWatsonParticipant stay for systemBilling). See loadWatson().
 * Watson project (joined by EMAIL, never by profileid: profileid != Watson participantid).
 * Field names are the ones the onboarding screen WRITES into Watson
 * (starlabs-angular create-watson-profile.component.ts ~1745-1965):
 *   ParticipantPurchases { fee (base, without GST), gst (18%), gross (fee + gst), originalfee, product (label),
 *     purchasestatus: active | upgrade | downgrade | addons | cancelled, purchasetype: journey | addons,
 *       (create-watson-profile: a new journey purchase — also the one an upgrade / downgrade creates — is "active";
 *        an UPGRADE stamps "upgrade" on the OLD purchase it replaced (not cancelled, still counted in the value, like
 *        the Watson profile screen); a DOWNGRADE stamps "downgrade" + cancelled on the OLD purchase. So "upgrade" /
 *        "downgrade" mean "upgraded / downgraded FROM this", never "this is the upgrade".)
 *     product = the sales lead's free-text purchaselabel — no journey id / atcmodel is stored in Watson, so the
 *       program (purchases[].program) is matched on that label (../program.js JOURNEY_FAMILIES).
 *     status: "Fully Paid" | "due", cancelled, installmentamount, installmentstartmonth "YYYY-MM", paymentday,
 *     installmentsData[], purchasedate ("YYYY-MM-DD") / purchasedate_ts, salesperson }
 *   ParticipantPayments { receipt (amount received incl. GST), fee, gst, date / paymentdate, type, p_type,
 *     newpaymentamount, scheduleamount, additionalamount, bulkamount } — NO purchaseid: payments are not linked
 *     to a purchase, so they are allocated only when the link is unambiguous (see allocate()).
 *   Participants.pp_* = the EMI plan + totals (pp_totalpurchasevalue, pp_totalpaid, pp_balance, pp_status, …).
 *   Payment Schedule (confirmed in watson-cloud-functions, 2026-11-24): { date (Timestamp), month, year, day, amount,
 *     emischedule, bulkschedule, actualamountreceived, participantid, docid, cancelled } — NO status / instalment number
 *     stored; the Watson endpoint getParticipantFinance adds status (paid | overdue | upcoming | cancelled) and
 *     installmentno with Watson's own cumulative rule (computePaymentsSchedule).
 *   ParticipantPayments.cancelled = true -> not a payment (Watson excludes it everywhere); date is "YYYY-MM-DD".
 *   emi pause { participantid, date, pausestatus } -> summary.emiPauses. pausestatus null / "" / "emipause" = an EMI
 *     pause, any other value = an EMI skip (Watson service.js:624). No reason field is written.
 * GST basis (T9, 2026-12-02): pp_totalpurchasevalue and pp_balance are EXCL. GST — onboarding writes
 * pp_balance = totalpurchasevalue - ceil(initialpayment / 1.18) (create-watson-profile.component.ts:1452) — while an
 * EMI / installment amount is a payment, INCL. GST. So EMIs left ≈ ceil(balance × 1.18 / EMI).
 * No payment statement / receipt document can be produced here: summary.statementAvailable is false.
 * Older guessed names (totalPurchaseValue, purchaselabel, amount, installmentstartdate, …) stay as fallbacks.
 *
 * StarLabs side (always read, also when Watson is not configured): participant metadata.financialstatus,
 * paymentplan, lastpaymentdate, pp_totalpaid, pp_totalpurchasevalue, currentemi, financedata (next EMI) —
 * a copy Watson pushes through dashboardPaymentplanWatsonRequest.
 */
const { C, docsOf, docById, dbFor, getAllByRef } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toDay, daysUntil, refId, normalizeStatus, newestFirst, sinceFilter, tally,
} = require("../envelope");
const watsonApi = require("../watsonApi");
// Program of a Watson purchase from its label (Watson stores no journey id / atcmodel) — shared rule, ../program.js
const { programOfLabel } = require("../program");

/** current_journey candidate | upgraded_from | downgraded_from | addon | cancelled — see the header. */
function roleOf(pu, cancelled) {
  const ps = String(pu.purchasestatus ?? "").toLowerCase();
  if (ps === "downgrade") return "downgraded_from";
  if (ps === "upgrade") return "upgraded_from";
  if (cancelled) return "cancelled";
  if (ps === "addons" || String(pu.purchasetype ?? "").toLowerCase() === "addons") return "addon";
  return "journey";
}

const num = (...vals) => { for (const v of vals) { const n = Number(v); if (v != null && v !== "" && Number.isFinite(n)) return n; } return 0; };
const numOrNull = (...vals) => { for (const v of vals) { const n = Number(v); if (v != null && v !== "" && Number.isFinite(n)) return n; } return null; };
const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
const isPaid = (p) => p.status === "success" || p.status === "paid";

function projectPayment(p) {
  const amount = num(p.receipt, p.amount, p.paidamount, p.paymentamount);
  const fee = numOrNull(p.fee), gst = numOrNull(p.gst);
  return {
    id: p.id,
    paymentdate: toIso(first(p.paymentdate, p.date, p.paidon, p.created)),
    amount, fee, gst,
    mode: first(p.paymentmode, p.mode, p.method),
    type: p.type ?? null, ptype: p.p_type ?? null,
    // Watson marks reversed payments cancelled: true (never counted as paid)
    status: p.cancelled === true ? "cancelled" : normalizeStatus(first(p.status, p.paymentstatus, "success")),
    installmentNo: first(p.installmentno, p.installmentNo, p.emino) ?? null,
    purchaseid: first(p.purchaseid, refId(p.purchaseref)),
    applied: { newpayment: num(p.newpaymentamount), schedule: num(p.scheduleamount), additional: num(p.additionalamount), bulk: num(p.bulkamount) },
  };
}

function projectSchedule(s, now) {
  const date = toIso(first(s.date, s.duedate, s.installmentdate));
  const raw = normalizeStatus(first(s.status, s.paymentstatus, ""));
  let status = raw;
  if (raw === "not_started" || raw === "pending" || raw === "scheduled") {
    status = date && new Date(date).getTime() < now.getTime() ? "overdue" : "upcoming";
  }
  return {
    date, amount: num(s.amount, s.installmentamount, s.emiamount),
    installmentNo: first(s.installmentno, s.installmentNo, s.emino) ?? null, status,
    purchaseid: first(s.purchaseid, refId(s.purchaseref)),
  };
}

/**
 * Rows carry purchaseid only when Watson links them. Unlinked rows go to the single live purchase when there
 * is exactly one; otherwise they stay unallocated (they are NOT copied into every purchase any more).
 */
function allocate(rows, purchases) {
  const live = purchases.filter((pu) => pu.cancelled !== true && pu.purchasestatus !== "cancelled");
  const single = live.length === 1 ? live[0].id : purchases.length === 1 ? purchases[0].id : null;
  const by = new Map(purchases.map((pu) => [pu.id, []]));
  const unallocated = [];
  for (const r of rows) {
    const target = r.purchaseid && by.has(r.purchaseid) ? r.purchaseid : !r.purchaseid ? single : null;
    if (target) by.get(target).push(r); else unallocated.push(r);
  }
  return { by, unallocated };
}

function projectPurchase(pu, pays, sch) {
  const fee = numOrNull(pu.fee), gst = numOrNull(pu.gst);
  const gross = numOrNull(pu.gross) ?? (fee != null ? fee + (gst ?? 0) : null);
  const value = gross ?? num(pu.totalPurchaseValue, pu.totalpurchasevalue, pu.purchasevalue, pu.amount);
  const purchasestatus = pu.purchasestatus ?? null;
  const cancelled = pu.cancelled === true || purchasestatus === "cancelled";
  const paidRows = pays.filter(isPaid);
  const paid = paidRows.reduce((a, p) => a + p.amount, 0);
  const paidFee = paidRows.every((p) => p.fee != null) && paidRows.length ? paidRows.reduce((a, p) => a + p.fee, 0) : null;
  const paidGst = paidRows.every((p) => p.gst != null) && paidRows.length ? paidRows.reduce((a, p) => a + p.gst, 0) : null;
  const hasEmi = pu.installmentamount != null || pu.installmentstartmonth || pu.installmentstartdate || pu.installmentatend != null;
  return {
    id: pu.id,
    purchasedate: toIso(first(pu.purchasedate_ts, pu.purchasedate)),
    product: first(pu.product, pu.purchaselabel), purchaselabel: first(pu.product, pu.purchaselabel),
    purchasestatus, purchasetype: pu.purchasetype ?? null,
    role: roleOf(pu, cancelled), program: programOfLabel(first(pu.product, pu.purchaselabel)),
    journeytype: pu.journeytype ?? null, journey: pu.journey ?? null,
    status: cancelled ? "cancelled" : normalizeStatus(first(pu.status, "active")), cancelled,
    addons: Array.isArray(pu.addons) ? pu.addons : [],
    fee, gst, gross, gstRatePct: fee && gst != null ? Math.round((gst / fee) * 100) : null,
    originalfee: numOrNull(pu.originalfee),
    purchaseValue: value, paid, balance: Math.max(0, value - paid), paidFee, paidGst,
    salesperson: pu.salesperson ?? null,
    emi: hasEmi ? {
      installmentAmount: num(pu.installmentamount, pu.emiamount),
      installmentstartmonth: pu.installmentstartmonth ?? (toIso(pu.installmentstartdate)?.slice(0, 7) ?? null),
      paymentday: pu.paymentday ?? null, installmentatend: pu.installmentatend === true,
      plannedInstallments: Array.isArray(pu.installmentsData) ? pu.installmentsData.length : null,
      installmentsPaid: pays.length,
      installmentsDue: sch.filter((s) => s.status === "upcoming" || s.status === "overdue").length,
    } : null,
    cancel: cancelled ? { amount: numOrNull(pu.purchasecancelamount), date: toIso(pu.purchasecanceldate) } : null,
    downgradeoweus: num(pu.downgradeoweus), upgradefromwatsonpurchaseid: pu.upgradefromwatsonpurchaseid ?? null,
    counts: { payments: pays.length, scheduleUpcoming: sch.filter((s) => s.status === "upcoming").length, schedulePaid: sch.filter((s) => s.status === "paid").length, scheduleOverdue: sch.filter((s) => s.status === "overdue").length },
    payments: newestFirst(pays, "paymentdate"),
    schedule: [...sch].sort((a, b) => (a.date || "").localeCompare(b.date || "")),
  };
}

/** Balance under this is treated as fully paid — the app's own rule (journeycoach-dashboard AR health: balance < 100). */
const FULLY_PAID_BELOW = 100;

/**
 * financialstatus (participant metadata, pushed by Watson) -> the support process branch (#11942):
 *   regular -> regular · locked -> locked · "fully paid" (or balance < 100) -> payment_completed ·
 *   defaulted / late / discontinued / banned / anything else -> not_covered (no branch in the process yet).
 */
function financialBranchOf(status, fullyPaid) {
  const s = String(status ?? "").trim().toLowerCase();
  if (s === "fully paid" || s === "fully_paid" || s === "payment completed" || fullyPaid === true) return "payment_completed";
  if (s === "regular") return "regular";
  if (s === "locked") return "locked";
  return s ? "not_covered" : null;
}

/**
 * StarLabs participant metadata — the finance state Watson pushes (dashboardPaymentplanWatsonRequest: financialstatus,
 * paymentplan, lastpaymentdate, pp_totalpaid, pp_totalpurchasevalue, currentemi, financedata) plus what
 * participantmetadata.js projects from participantsproduct (consumed / unconsumed / active products, gifts / addons /
 * bonus, subscription window). names: Map("products/<id>" -> doc) for product names.
 */
function starlabsFinance(pmd, names = new Map()) {
  if (!pmd) return null;
  const fd = pmd.financedata && typeof pmd.financedata === "object" ? pmd.financedata : null;
  const value = numOrNull(pmd.pp_totalpurchasevalue), paid = numOrNull(pmd.pp_totalpaid);
  // the app computes the balance the same way (journeycoach-dashboard: pp_totalpurchasevalue - pp_totalpaid)
  const balance = value != null && paid != null ? Math.max(0, value - paid) : null;
  const fullyPaid = balance != null && value > 0 ? balance < FULLY_PAID_BELOW : null;
  const ids = (k) => (Array.isArray(pmd[k]) ? pmd[k].map((x) => refId(x) ?? String(x)).filter(Boolean) : []);
  const named = (k) => ids(k).map((id) => {
    const d = names.get(`products/${id}`);
    return { productid: id, productname: d ? first(d.product, d.name, d.title) : null };
  });
  return {
    source: "participant metadata",
    financialstatus: pmd.financialstatus ?? null, paymentplan: pmd.paymentplan ?? null,
    lastpaymentdate: toIso(pmd.lastpaymentdate), totalpaid: paid, totalpurchasevalue: value, balance, fullyPaid,
    currentemi: numOrNull(pmd.currentemi), minimumpayment: numOrNull(pmd.minimumpayment),
    nextEmi: fd ? {
      date: toIso(fd.date),
      status: fd.status ?? null,                         // schedule | newpayment
      paymentstatus: fd.paymentstatus ?? null,           // missed | extrapaid | …
      computedamount: numOrNull(fd.computedamount), scheduleamount: numOrNull(fd.scheduleamount),
      receipt: numOrNull(fd.receipt), newpaymentamount: numOrNull(fd.newpaymentamount), additionalamount: numOrNull(fd.additionalamount),
      revivedreceipts: numOrNull(fd.revivedreceipts), lockedemi: numOrNull(fd.lockedemi),
      paymentday: fd.paymentday ?? null, customerstatus: fd.customerstatus ?? null,
      paymentmap: fd.paymentmap && typeof fd.paymentmap === "object" ? Object.fromEntries(Object.entries(fd.paymentmap).map(([k, v]) => [k, numOrNull(v)])) : null,
    } : null,
    // product usage (participantmetadata.js from participantsproduct.status)
    products: {
      consumed: named("consumedproducts"),        // status completed
      active: named("activeproduct"),             // initiated / ongoing
      available: named("unconsumedproducts"),     // not started yet
      gifts: ids("gifts"), addons: ids("addons"), bonus: ids("bonus"),
    },
    subscriptionstart: toIso(pmd.subscriptionstart), subscriptionend: toIso(pmd.subscriptionend),
    lastsubscriptionstart: toIso(pmd.lastsubscriptionstart), lastsubscriptionend: toIso(pmd.lastsubscriptionend),
    activejourney: refId(pmd.activejourney ?? null), journeystatus: pmd.journeystatus ?? null,
  };
}

/**
 * Amount of the last payment from financedata.paymentmap ({"YYYY-MM-DD": amount} — the current period only, as the
 * expense planner reads it). The key day is tried in IST and UTC. null when the last payment is outside the period.
 */
function lastPaymentFromMap(lastIso, paymentmap) {
  if (!lastIso || !paymentmap) return null;
  const t = new Date(lastIso).getTime();
  if (!Number.isFinite(t)) return null;
  for (const key of [new Date(t + 330 * 60000).toISOString().slice(0, 10), new Date(t).toISOString().slice(0, 10)]) {
    if (paymentmap[key] != null) return { amount: paymentmap[key], date: key, source: "participant metadata paymentmap" };
  }
  return null;
}

const GST_FACTOR = 1.18;
/**
 * EMIs left ≈ balance (excl. GST) × 1.18 / EMI (incl. GST), rounded up. An estimate: an uneven last instalment or
 * extra payments shift it. The 1-paisa tolerance keeps float noise (e.g. 1.18 × 100 = 118.00000000000001) from adding one.
 */
function remainingEstimateOf(balance, emi) {
  if (balance == null || !(emi > 0)) return null;
  return balance < FULLY_PAID_BELOW ? 0 : Math.ceil((balance * GST_FACTOR) / emi - 1e-6);
}

/** Watson "emi pause" row -> kind emipause | emiskip, by Watson's own rule (service.js:624). */
const pauseKindOf = (ps) => ([null, undefined, "", "emipause"].includes(ps) ? "emipause" : "emiskip");

const EMI_PAUSE =/\b(stop|pause|hold|halt|defer|postpone|suspend|freeze|skip)\b[^.]{0,40}\b(emi|instal+ments?|payments?)\b|\b(emi|instal+ments?)\b[^.]{0,40}\b(stop|pause|hold|halt|defer|postpone|suspend|freeze|skip)/i;

const EMI_RESCHEDULE = /\b(reschedul\w*|restructur\w*|re-schedul\w*)\b[^.]{0,40}\b(emi|instal+ments?|payments?|plan)\b|\b(emi|instal+ments?|payments?)\b[^.]{0,40}\b(reschedul\w*|restructur\w*|re-schedul\w*)/i;

/** Team actions — REPORTED only (the finance team acts in Watson). */
function teamActionsOf({ issueText, branch, status, nextEmi, balance }) {
  const acts = [];
  if (issueText && EMI_PAUSE.test(issueText)) {
    acts.push({ action: "review_emi_pause", who: "finance team", subjectToApproval: true,
      detail: `Participant asks to stop / pause the EMI. Route to the finance team for review — a pause is subject to approval.${balance != null ? ` Balance ₹${Number(balance).toLocaleString("en-IN")}.` : ""}${nextEmi?.date ? ` Next EMI ${toDay(nextEmi.date)}.` : ""}` });
  }
  if (issueText && EMI_RESCHEDULE.test(issueText)) {
    acts.push({ action: "review_emi_reschedule", who: "finance team", subjectToApproval: true,
      detail: `Participant asks to reschedule / restructure the EMI. Route to the finance team — a new schedule is subject to approval.${balance != null ? ` Balance ₹${Number(balance).toLocaleString("en-IN")} excl. GST.` : ""}` });
  }
  if (branch === "not_covered") acts.push({ action: "finance_review_status", who: "finance team", detail: `Financial status "${status}" has no branch in the support process — confirm the reply with the finance team.` });
  if (nextEmi?.paymentstatus === "missed") acts.push({ action: "follow_up_missed_emi", who: "finance team", detail: `The scheduled EMI${nextEmi.date ? ` of ${toDay(nextEmi.date)}` : ""} is marked missed.` });
  return acts;
}

/** Pure ledger used by finance AND systemBilling: every payment / schedule row exactly once. */
function ledgerOf(raw, now) {
  const payments = (raw.payments || []).map(projectPayment);
  const schedule = (raw.schedule || []).map((s) => projectSchedule(s, now));
  const purchasesRaw = raw.purchases || [];
  const payAlloc = allocate(payments, purchasesRaw), schAlloc = allocate(schedule, purchasesRaw);
  const purchases = purchasesRaw.map((pu) => projectPurchase(pu, payAlloc.by.get(pu.id) || [], schAlloc.by.get(pu.id) || []));
  return { payments, schedule, purchases, unallocatedPayments: payAlloc.unallocated, unallocatedSchedule: schAlloc.unallocated };
}

/** Pure projection. raw = { participant (Watson doc), purchases[], payments[], schedule[], pmd? (StarLabs), watsonNote? } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const w = raw.participant || {};
  const sl = starlabsFinance(raw.pmd, raw.names || new Map());
  const led = ledgerOf(raw, now);
  let purchases = newestFirst(led.purchases, "purchasedate");
  const total = purchases.length;
  const live = purchases.filter((p) => !p.cancelled);
  // current = newest live JOURNEY purchase (not an add-on, not one that was upgraded from); else the newest live one
  const current = live.find((p) => p.role === "journey") || live[0] || null;
  purchases = sinceFilter(purchases, "purchasedate", since).slice(0, limit);

  const upcoming = led.schedule.filter((s) => s.status === "upcoming").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const paidRows = led.payments.filter(isPaid);
  // totals: Watson first; without a Watson record, participant metadata (it carries the same pp_* Watson pushes) —
  // never 0 just because Watson could not be read
  const hasWatson = !!raw.participant;
  const totalsSource = hasWatson ? "watson" : sl && (sl.totalpurchasevalue != null || sl.totalpaid != null) ? "participant metadata" : null;
  const totalValue = hasWatson ? num(w.pp_totalpurchasevalue, live.reduce((a, p) => a + p.purchaseValue, 0)) : num(sl?.totalpurchasevalue);
  const totalPaid = hasWatson ? num(w.pp_totalpaid, paidRows.reduce((a, p) => a + p.amount, 0)) : num(sl?.totalpaid);
  const balance = hasWatson ? num(w.pp_balance, Math.max(0, totalValue - totalPaid)) : Math.max(0, totalValue - totalPaid);
  const fullyPaid = totalValue > 0 ? balance < FULLY_PAID_BELOW : null;
  const sumOrNull = (rows, k) => (rows.length && rows.every((r) => r[k] != null) ? rows.reduce((a, r) => a + r[k], 0) : null);
  const totalFee = sumOrNull(live, "fee"), totalGst = sumOrNull(live, "gst");
  const paidFee = sumOrNull(paidRows, "fee"), paidGst = sumOrNull(paidRows, "gst");
  const next = upcoming[0] || null;
  const financialstatus = sl?.financialstatus ?? null;
  const financialBranch = financialBranchOf(financialstatus, fullyPaid);
  // next EMI: Watson schedule when there is one, else participant metadata financedata
  const nextEmi = next ? { date: next.date, amount: next.amount, source: "watson schedule" }
    : sl?.nextEmi?.date ? { date: sl.nextEmi.date, amount: sl.nextEmi.computedamount ?? sl.nextEmi.scheduleamount ?? null, paymentstatus: sl.nextEmi.paymentstatus, source: "participant metadata" } : null;
  const teamActions = teamActionsOf({ issueText: opts.issueText, branch: financialBranch, status: financialstatus, nextEmi: { ...(sl?.nextEmi || {}), date: nextEmi?.date ?? null }, balance });
  const currentEmi = numOrNull(w.currentemi, sl?.currentemi);
  const lastPaymentDate = toIso(first(w.lastpaymentdate, w.pp_lastpayment, sl?.lastpaymentdate));
  // last single payment: newest paid Watson row, else the paymentmap entry for lastpaymentdate, else unknown
  const lastRow = newestFirst(paidRows, "paymentdate")[0] || null;
  const lastPayment = lastRow ? { amount: lastRow.amount, date: lastRow.paymentdate, source: "watson payments" }
    : lastPaymentFromMap(lastPaymentDate, sl?.nextEmi?.paymentmap);
  const installmentsDue = numOrNull(w.pp_installmentsdue);
  // only when a balance is actually known (no totals -> balance is a placeholder 0, not "nothing left")
  const installmentsRemainingEstimate = totalsSource ? remainingEstimateOf(balance, numOrNull(w.pp_installmentamount, currentEmi)) : null;
  const prodList = (xs) => (xs || []).map((p) => p.productname || p.productid).join(", ");

  const head = raw.participant
    ? `Purchase value ${inr(totalValue)}${totalFee != null && totalGst != null ? ` (${inr(totalFee)} + ${inr(totalGst)} GST)` : ""}, paid ${inr(totalPaid)}${paidFee != null && paidGst != null ? ` (${inr(paidFee)} + ${inr(paidGst)} GST)` : ""}, balance ${inr(balance)} excl. GST` +
      (w.pp_status ? ` · EMI ${w.pp_status} (${w.pp_frequency || "?"}, ${inr(num(w.pp_installmentamount))}, ${num(w.pp_installmentspaid)} paid / ${num(w.pp_installmentsdue)} due)` : " · no EMI plan") +
      (next ? ` · next due ${toDay(next.date)} ${inr(next.amount)}` : "") +
      (current ? ` · current purchase ${current.product || current.id} (${[current.purchasestatus || current.status, current.program?.family && current.program.family !== "other" ? current.program.family : null].filter(Boolean).join(", ")})` : "") +
      (financialstatus ? ` · finance status ${financialstatus}` : "")
    : `${raw.watsonNote || "No Watson finance record for this participant."}${financialstatus ? ` · finance status ${financialstatus} (participant metadata)` : ""}` +
      (totalsSource ? ` · from participant metadata: value ${inr(totalValue)}, paid ${inr(totalPaid)}, balance ${inr(balance)} excl. GST${fullyPaid ? " (fully paid)" : ""}` : "") +
      (nextEmi ? ` · next EMI ${toDay(nextEmi.date)}${nextEmi.amount != null ? ` ${inr(nextEmi.amount)}` : ""}${nextEmi.paymentstatus ? ` (${nextEmi.paymentstatus})` : ""}` : "") +
      (installmentsRemainingEstimate != null ? ` · about ${installmentsRemainingEstimate} EMIs left (estimate)` : "") +
      (lastPaymentDate ? ` · last payment ${toDay(lastPaymentDate)}${lastPayment ? ` ${inr(lastPayment.amount)}` : ""}` : "");
  const tail = (financialBranch ? ` · branch ${financialBranch}` : "") +
    (sl?.subscriptionend ? ` · subscription until ${toDay(sl.subscriptionend)}` : "") +
    (sl?.products.consumed.length || sl?.products.available.length ? ` · consumed: ${prodList(sl.products.consumed) || "none"}; available: ${prodList(sl.products.available) || "none"}` : "") +
    (teamActions.length ? ` · team actions: ${teamActions.map((a) => a.action).join(", ")}` : "");

  return envelope({
    now,
    summary: {
      headline: head + tail,
      watsonparticipantid: w.id ?? null,
      // Watson endpoint result: via http | null; status ok | not_found | not_configured | error
      watson: raw.watson ?? { via: raw.participant ? "unknown" : null, status: raw.participant ? "ok" : null, error: null, ms: null },
      customerstatus: w.customerstatus ?? null, financialstatus, currency: "INR",
      financialBranch, // regular | locked | payment_completed | not_covered (defaulted / late / discontinued / banned …)
      totalPurchaseValue: totalValue, totalPaid, balance, fullyPaid, totalsSource,
      nextEmi,
      products: sl?.products ?? null, // consumed / active / available (+ gifts / addons / bonus) from participant metadata
      subscriptionstart: sl?.subscriptionstart ?? null, subscriptionend: sl?.subscriptionend ?? null,
      teamActions,
      // Watson "emi pause" rows (an approved pause of the EMI), newest first
      // pausestatus as stored; kind = emipause | emiskip (Watson service.js:624); reason is not written by Watson (kept if present)
      emiPauses: newestFirst((raw.emipause || []).map((e) => ({ id: e.id ?? null, date: toIso(e.date), pausestatus: e.pausestatus ?? null, kind: pauseKindOf(e.pausestatus), reason: e.reason ?? e.remarks ?? null })), "date"),
      // value and balance are excl. GST; EMI / installment amounts and receipts are incl. GST
      amountsBasis: { totalPurchaseValue: "excl. GST", balance: "excl. GST", installmentAmount: "incl. GST", currentEmi: "incl. GST", payments: "incl. GST (receipt)" },
      // no statement / receipt document is produced by this tool — the finance team issues it from Watson
      statementAvailable: false,
      totalFee, totalGst, paidFee, paidGst,
      currentPurchase: current ? {
        id: current.id, product: current.product, purchasestatus: current.purchasestatus, purchasetype: current.purchasetype, purchasedate: current.purchasedate,
        role: current.role, program: current.program,
        fee: current.fee, gst: current.gst, gross: current.gross, installmentAmount: current.emi?.installmentAmount ?? null, installmentstartmonth: current.emi?.installmentstartmonth ?? null,
      } : null,
      purchaseStatuses: tally(led.purchases.map((p) => ({ s: p.purchasestatus ?? "unknown" })), "s"),
      emiStatus: w.pp_status ?? null, emiFrequency: w.pp_frequency ?? null,
      // instalment counts exist only in Watson: null = unknown (never 0 just because Watson could not be read)
      installmentAmount: numOrNull(w.pp_installmentamount), installmentsPaid: numOrNull(w.pp_installmentspaid), installmentsDue,
      // balance / EMI rounded up — for the reply when Watson's count is unknown; installmentsDue (Watson) wins when present
      installmentsRemainingEstimate,
      installmentsRemaining: installmentsDue != null ? { value: installmentsDue, source: "watson" } : installmentsRemainingEstimate != null ? { value: installmentsRemainingEstimate, source: "estimate" } : null,
      currentEmi, paymentDay: w.pp_paymentday ?? sl?.nextEmi?.paymentday ?? null,
      // next due: Watson schedule, else participant metadata financedata (summary.nextEmi)
      nextDueDate: nextEmi ? nextEmi.date : null, nextDueAmount: nextEmi ? nextEmi.amount : null, daysUntilNextDue: nextEmi?.date ? daysUntil(nextEmi.date, now) : null,
      lastPaymentDate,
      // { amount, date, source: watson payments | participant metadata paymentmap } — null when only Watson knows it
      lastPayment, lastPaymentAmount: lastPayment ? lastPayment.amount : null,
      nachReceived: w.nachrecieved === true, paymentCommitment: w.paymentcommitment ?? null, paymentCommitmentUpdatedAt: toIso(w.paymentcommitmentupdateddate),
      firstpurchasedate: toIso(w.firstpurchasedate), recentpurchasedate: toIso(w.recentpurchasedate),
      billingname: w.billingname ?? null, billingemail: w.billingemail ?? null, billingnumber: w.billingnumber ?? null,
      billingaddress: w.billingaddress ?? null, gstno: w.gstno ?? null, tdsenabled: w.tdsenabled === true,
      starlabs: sl,
      unallocatedPayments: led.unallocatedPayments,
    },
    counts: {
      total,
      purchasesActive: led.purchases.filter((p) => !p.cancelled && (p.purchasestatus ?? "active") !== "downgrade").length,
      purchasesCompleted: led.purchases.filter((p) => p.status === "completed" || p.status === "fully_paid").length,
      purchasesCancelled: led.purchases.filter((p) => p.cancelled).length,
      upgrades: led.purchases.filter((p) => p.purchasestatus === "upgrade").length,
      downgrades: led.purchases.filter((p) => p.purchasestatus === "downgrade").length,
      addonPurchases: led.purchases.filter((p) => p.purchasestatus === "addons" || p.purchasetype === "addons").length,
      payments: led.payments.length,
      paymentsSuccess: paidRows.length,
      paymentsFailed: led.payments.filter((p) => p.status === "failed").length,
      unallocatedPayments: led.unallocatedPayments.length,
      scheduleUpcoming: upcoming.length,
      schedulePaid: led.schedule.filter((s) => s.status === "paid").length,
      scheduleOverdue: led.schedule.filter((s) => s.status === "overdue").length,
    },
    items: purchases,
  });
}

/** Finds the Watson participant by email (then profileid) — returns raw doc or null. */
async function findWatsonParticipant(participant) {
  if (!dbFor(C.W_PARTICIPANTS)) return null;
  if (participant.email) {
    const byEmail = await docsOf(C.W_PARTICIPANTS, (c) => c.where("email", "==", participant.email).limit(1));
    if (byEmail.length) return byEmail[0];
  }
  const byPid = await docsOf(C.W_PARTICIPANTS, (c) => c.where("profileid", "==", participant.profileid).limit(1));
  return byPid[0] || null;
}

async function loadRaw(participant) {
  const w = await findWatsonParticipant(participant);
  if (!w) return null;
  const [purchases, payments, schedule] = await Promise.all([
    docsOf(C.W_PURCHASES, (c) => c.where("participantid", "==", w.id)),
    docsOf(C.W_PAYMENTS, (c) => c.where("participantid", "==", w.id)),
    docsOf(C.W_SCHEDULE, (c) => c.where("participantid", "==", w.id)),
  ]);
  return { participant: w, purchases, payments, schedule };
}

/**
 * Watson data for finance (operator, 2026-11-23): the Watson HTTP endpoint only (Watson serves its own data — no
 * direct read of the Watson Firestore). Not configured / failed -> participant metadata answers. A "not found" from
 * the endpoint means no Watson record.
 * -> { raw | null, watson: { via, status, error, ms }, note }
 */
async function loadWatson(participant) {
  const api = await watsonApi.fetchFinance(participant);
  const watson = { via: api.status === "not_configured" ? null : "http", status: api.status, error: api.error ?? null, ms: api.ms ?? null };
  if (api.status === "ok") return { raw: api.raw, watson };
  const note = api.status === "not_found" ? "No Watson finance record for this participant."
    : api.status === "not_configured" ? "Finance unavailable: Watson endpoint not configured."
      : `Watson endpoint failed (${api.error}).`;
  return { raw: null, watson, note };
}

async function load(profileid, opts = {}, ctx = {}) {
  const { now } = parseOptions(opts);
  const pmd = await docById(C.PMD, profileid).catch(() => null);
  // product names for the consumed / active / available lists on participant metadata
  const pids = pmd ? [...new Set(["consumedproducts", "unconsumedproducts", "activeproduct"].flatMap((k) => (Array.isArray(pmd[k]) ? pmd[k] : []).map((x) => refId(x) ?? String(x))))].filter(Boolean) : [];
  const names = pids.length ? await getAllByRef(pids.slice(0, 200).map((id) => `products/${id}`)).catch(() => new Map()) : new Map();
  const sl = starlabsFinance(pmd, names);
  const w = await loadWatson(ctx.participant || { profileid, email: null });
  if (w.raw) return project({ ...w.raw, pmd, names, watson: w.watson }, opts);
  // participant metadata still answers when Watson cannot be read
  if (sl) return project({ participant: null, purchases: [], payments: [], schedule: [], pmd, names, watsonNote: w.note, watson: w.watson }, opts);
  return emptyEnvelope(w.note, now, { watson: w.watson });
}

module.exports = Object.freeze({
  name: "finance",
  description: "Purchases from Watson — fetched from the Watson HTTP endpoint (WATSON_FINANCE_URL, x-api-key WATSON_FINANCE_KEY), else participant metadata; summary.watson says what happened (status ok | not_found | not_configured | error) — (fee + GST = gross, product, purchase status active | upgrade | downgrade | addons | cancelled), payments (receipt with GST split), EMI plan (pp_*), balance, next due, plus participant metadata: financialstatus -> financialBranch (regular | locked | payment_completed | not_covered), totals and balance (value - paid; < 100 = fully paid, the app's rule) used when Watson has no record, the full next-EMI map (financedata incl. paymentstatus missed / extrapaid, lockedemi), consumed / active / available products and the subscription window; purchase value and balance are EXCL. GST (amountsBasis; EMIs-left estimate = balance × 1.18 / EMI), emi pauses with pausestatus (emipause | emiskip), statementAvailable false (no statement document from this tool); team actions (review_emi_pause when issueText asks to stop / pause the EMI, review_emi_reschedule when it asks to reschedule / restructure it, finance_review_status, follow_up_missed_emi) are reported only. NOT for what products are in the package (use purchase).",
  input_schema: Object.freeze({ ...PARTICIPANT_INPUT_SCHEMA, properties: { ...PARTICIPANT_INPUT_SCHEMA.properties,
    issueText: { type: "string", description: "The participant's own words. A request to stop / pause the EMI adds team action review_emi_pause; a request to reschedule / restructure it adds review_emi_reschedule (finance team, subject to approval)." } } }),
  sources: [C.PRODUCTS.name, C.W_PARTICIPANTS.name, C.W_PURCHASES.name, C.W_PAYMENTS.name, C.W_SCHEDULE.name, C.PMD.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }, ctx),
  load, loadRaw, loadWatson, project, findWatsonParticipant, ledgerOf, starlabsFinance, allocate, financialBranchOf, teamActionsOf, FULLY_PAID_BELOW, programOfLabel, roleOf,
  lastPaymentFromMap, remainingEstimateOf, pauseKindOf, GST_FACTOR,
});
