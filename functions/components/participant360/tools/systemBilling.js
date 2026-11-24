/**
 * systemBilling — past payments and upcoming instalments as one ledger (variant (a): the
 * participant-side ledger derived from Watson). Variant (b) — org-side vendor bills — has no data
 * source in either repo; DECISION PENDING with the operator (spec §7).
 *
 * Watson data comes from the Watson HTTP endpoint, exactly as finance gets it (finance.loadWatson — operator,
 * 2026-11-23). No endpoint / failure -> an empty envelope that says why (participant metadata has no payment rows,
 * so there is no ledger to fall back to). summary.watson reports the endpoint result.
 */
const { C } = require("../collection");
const finance = require("./finance");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions, toDay, daysUntil, newestFirst, sinceFilter, tally,
} = require("../envelope");

const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");

/** Pure projection. raw = same as finance.project input */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const fin = finance.project(raw, { ...opts, limit: 1000, since: null }).data;
  // every payment / schedule row exactly once (Watson payments carry no purchaseid, so per-purchase lists can't be summed)
  const led = finance.ledgerOf(raw, now);
  const rows = [];
  for (const pu of led.purchases) {
    for (const p of pu.payments) if (p.status !== "cancelled") rows.push({ kind: "payment", id: p.id, date: p.paymentdate, amount: p.amount, fee: p.fee, gst: p.gst, installmentNo: p.installmentNo, purchaseid: pu.id, purchaselabel: pu.product, mode: p.mode ?? p.type, status: p.status === "failed" ? "failed" : "paid", paidAt: p.paymentdate, paymentId: p.id });
    for (const s of pu.schedule) if (s.status !== "paid" && s.status !== "cancelled") rows.push({ kind: "payment", id: `sch_${pu.id}_${s.installmentNo ?? s.date}`, date: s.date, amount: s.amount, fee: null, gst: null, installmentNo: s.installmentNo, purchaseid: pu.id, purchaselabel: pu.product, mode: fin.summary.paymentCommitment, status: s.status, paidAt: null, paymentId: null });
  }
  for (const p of led.unallocatedPayments) if (p.status !== "cancelled") rows.push({ kind: "payment", id: p.id, date: p.paymentdate, amount: p.amount, fee: p.fee, gst: p.gst, installmentNo: p.installmentNo, purchaseid: null, purchaselabel: null, mode: p.mode ?? p.type, status: p.status === "failed" ? "failed" : "paid", paidAt: p.paymentdate, paymentId: p.id });
  for (const s of led.unallocatedSchedule) if (s.status !== "paid" && s.status !== "cancelled") rows.push({ kind: "payment", id: `sch_unallocated_${s.installmentNo ?? s.date}`, date: s.date, amount: s.amount, fee: null, gst: null, installmentNo: s.installmentNo, purchaseid: null, purchaselabel: null, mode: fin.summary.paymentCommitment, status: s.status, paidAt: null, paymentId: null });
  const all = newestFirst(rows, "date");
  const total = all.length;
  const items = sinceFilter(all, "date", since).slice(0, limit);
  const t = tally(all, "status");
  const upcoming = all.filter((r) => r.status === "upcoming").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const next = upcoming[0] || null;
  const overdue = all.filter((r) => r.status === "overdue").reduce((a, r) => a + r.amount, 0);
  const lastPaid = all.find((r) => r.status === "paid") || null;
  return envelope({
    now,
    summary: {
      headline: total ? `Paid ${inr(fin.summary.totalPaid)} of ${inr(fin.summary.totalPurchaseValue)}, balance ${inr(fin.summary.balance)}` + (next ? ` · next due ${toDay(next.date)} ${inr(next.amount)} (${daysUntil(next.date, now)} days)` : " · nothing scheduled") + (overdue ? ` · OVERDUE ${inr(overdue)}` : "") : "No billing ledger on record for this participant.",
      currency: "INR", totalPurchaseValue: fin.summary.totalPurchaseValue, totalPaid: fin.summary.totalPaid, balance: fin.summary.balance,
      nextDueDate: next?.date ?? null, nextDueAmount: next?.amount ?? null, daysUntilNextDue: next ? daysUntil(next.date, now) : null,
      overdueAmount: overdue, lastPaidAt: lastPaid?.date ?? null, paymentMode: fin.summary.paymentCommitment ?? lastPaid?.mode ?? null,
      variant: "a:participant-ledger",
      watson: raw.watson ?? null,
    },
    counts: { total, paid: t.paid || 0, upcoming: t.upcoming || 0, overdue: t.overdue || 0, failed: t.failed || 0 },
    items,
  });
}

async function load(profileid, opts = {}, ctx = {}) {
  const { now } = parseOptions(opts);
  const w = await finance.loadWatson(ctx.participant || { profileid, email: null });
  if (w.raw) return project({ ...w.raw, watson: w.watson }, opts);
  const why = w.watson.status === "not_found" ? "No billing ledger on record for this participant."
    : w.watson.status === "not_configured" ? "Billing unavailable: Watson endpoint not configured."
      : `Billing unavailable: Watson endpoint failed (${w.watson.error}).`;
  return emptyEnvelope(why, now, { variant: "a:participant-ledger", watson: w.watson });
}

module.exports = Object.freeze({
  name: "systemBilling",
  description: "Billing ledger for the participant: past payments (paid | failed) and upcoming / overdue instalments in one list, with balance and next due. Variant (a) participant ledger, from the Watson HTTP endpoint (same as finance; summary.watson says whether it answered) — org-side vendor billing (b) is not implemented (cloud-billing.js export not deployed).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.W_PARTICIPANTS.name, C.W_PURCHASES.name, C.W_PAYMENTS.name, C.W_SCHEDULE.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }, ctx),
  load, project,
});
