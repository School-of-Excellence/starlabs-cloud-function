# 2026-12-02 — EiFlix affiliate sign-ups and payments go to SalesCRM

**Branch:** `eiflix-affiliate-signup`. **Status:** built, unit-tested (55 green), **not deployed** anywhere.
Paired work: the EiFlix web app (sends the code at sign-up) and `salescrm-cloudfunction` (captures the sign-up).

**If you are about to touch `components/eiflix-affiliate-crm.js`, the affiliate fields in
`verifyEmailOTPNewUsers`, or anything that writes `new_user_data` / `workshoppaymentlog`, read this first.**

---

## What it does

Someone opens an EiFlix link carrying an A&H affiliate code, e.g.
`https://eiflix.com/web/workshop/n3onsQOpfXoX3UN6nejn?ref=AH-NANDAK-QMS`, and creates an account. They become a
SalesCRM lead **locked to that affiliate at once**, stored in the CRM's `funnelpurchases`. When they later pay for
that workshop, the same order turns paid and the affiliate earns. Sign-ups without an affiliate code are not sent.

| Step | Where | What |
|---|---|---|
| 1 | `verifyEmailOTPNewUsers` | New optional fields `affiliatecode`, `affiliateentryurl`, `affiliateworkshopid`, `affiliatecapturedat`, `utm_*` (or a `utm` map), `fbclid`. A valid code is stored on the `new_user_data` doc as `affiliatecode` + `affiliate` { code, how: "link", from, entryurl, workshopid, capturedat, utm?, fbclid? }. An invalid code is ignored. **Sign-up never fails because of these fields.** |
| 2 | `eiflixAffiliateSignupToCrm` (c - `new_user_data/{docid}`) | Only when `affiliatecode` is set. POST `{BASE}/v1/purchases`, `status: "pending"`, `metadata.event: "signup"`, no `abandonafterminutes` (so the CRM makes the person and the lead now), `autocall: false`. |
| 3 | `eiflixAffiliatePaymentToCrm` (c - `workshoppaymentlog/{paymentid}`) | Only for an affiliate sign-up's payment. The same orderid, `status: "paid"`, `paymentid`, `purchasedat` = Razorpay's payment time, `amount` = the paid amount, `metadata.event: "payment"` (+ `affiliatecode`). |

`settleWorkshopPayment` writes `workshoppaymentlog/{paymentId}` once per payment (merge on retries), for every
settle path (verify, reconcile, sweep). Triggering on its creation means **no payment code was touched**.

## The contract (shared with the web app and the CRM — change all three together)

- **Code:** `/^AH-[A-Z0-9][A-Z0-9-]{1,30}$/` after trim + upper-case (the CRM's `CODE_RE`).
- **orderid:** `eiflix-<uid>-<workshopid or 'signup'>`. The CRM keeps one order per orderid, so every resend is safe.
  A payment for workshop W uses `eiflix-<uid>-W`: the sign-up's order when the link was W's, else a new paid order.
- **BASE:** `fir-sample-aae4a` → `https://us-central1-salesleadcrm.cloudfunctions.net/crmApi`; `starlabs-test` →
  `https://us-central1-salescrm-test-19.cloudfunctions.net/crmApi`; any other project sends nothing and writes nothing.
- **Key:** Secret Manager `SALESCRM_EIFLIX_KEY` (a CRM per-system key, system `eiflix`, scope `purchases:write`).
- **Switch:** `classify/eiflixcrm` `{ enabled: boolean, pipelineid: string }`. Missing, not enabled, or no
  `pipelineid` → nothing is sent, one log line, and the user doc records `off`.
- **Metadata** is a flat string map. The contract's names come first (`event`, `formname`, `affiliatecode`,
  `affiliatehow`, `eiflixuid`, `workshopid`, `entryurl`, `completeurl`, `platform`, `signedupat`, `utm_*`,
  `fbclid`), then every other sign-up field as a string (lower-case names). The CRM keeps only **30** pairs, so the
  list is cut at 30 here, never in the middle of the contract's names. Names the CRM reads with a meaning
  (`ref`, `test`, `page`) are never filled from a user field.
- Also sent, beyond the contract: `profileid` (the CRM matches Breakthroughs/EiFlix profiles on it) and the lead's
  `utm` map.

## Where the outcome is

On the user's `new_user_data` doc:

- `affiliate.crm` — the sign-up.
- `affiliate.crmpayments.<paymentid>` — each payment.

Both `{ status, orderid, purchaseid, result, personid, leadid, httpstatus, requestid, error, attempts,
phonedropped, at }`. `status`: `sent` · `failed` · `retrying` · `off` · `skipped`. To find sign-ups that never
reached the CRM: `affiliatecode` set and `affiliate.crm.status` not `sent`.

## Retries

- Network error, 5xx, **408, 409, 429**: 3 tries in the function (0 s, 2 s, 6 s). 409 is retried although it is a
  4xx: it is the CRM's "two requests raced, send it again".
- Still failing: the doc says `retrying` and the function throws; the trigger has `retry: true`, so Cloud Functions
  redelivers the event. Once the event is **6 hours** old (`MAX_RETRY_AGE_MS`) it is recorded `failed` and dropped.
  Any unexpected error follows the same age rule.
- Any other 4xx is final (`failed`). Exception: a 400 whose `fields` name the phone is sent once more **without the
  phone**, so a number the CRM can't read never loses the lead (`phonedropped: true`).

## Four things that will bite you

**1. `?ref=` means two things in EiFlix.** A friend referral carries a profile id (`refferedprofile`); an affiliate
link carries `AH-…`. A Firestore profile id never has a dash. Web builds older than this change put any `?ref=` into
`refferedprofile`, so an `AH-` value arriving there is moved to `affiliatecode` (`affiliate.from: "refferedprofile"`)
and `refferedprofile` is stored as `null`. A real profile id is never touched.

**2. A late sign-up must never undo a payment.** The CRM moves an order from `paid` back to `pending` if asked. The
sign-up trigger therefore re-reads the user doc and skips (`skipped`) when a payment for the same orderid was
already `sent`.

**3. `onDocumentCreated` only.** `verifyEmailOTPNewUsers` writes the doc with `set()`. If the CRM's
`personProfileWebhook` hands back a profile id whose `new_user_data` doc already exists (an old EiFlix account whose
Auth user was deleted), that write is an update and the sign-up is not sent. Rare; it shows as `affiliatecode`
without `affiliate.crm`.

**4. Re-buying the same workshop reuses the orderid.** The second payment updates the same CRM order (new
`paymentid` and amount). Whether that earns again is the CRM's rule, not ours.

## Files

- **New:** `functions/components/eiflix-affiliate-crm.js` (both triggers, the body builders, the sender).
- **Changed:** `functions/components/user_registration.js` (affiliate fields in `verifyEmailOTPNewUsers`),
  `functions/index.js` (two exports), `functions-manifest.json` (regenerated: 172 functions, 90 triggers).
- **Tests (local only — `functions/test/` is gitignored):** `functions/test/unit/eiflix-affiliate-crm.test.js`,
  55 tests: code format, request parsing, body = contract, metadata cap, retries, 4xx, phone fallback, payment
  mapping, the paid-first guard. `npx jest test/unit/eiflix-affiliate-crm.test.js`.

## Before deploying (operator, test first)

1. **CRM:** make a per-system key, system `eiflix`, scope `purchases:write`, on `salescrm-test-19` (and later
   `salesleadcrm`). Deploy the CRM's sign-up capture rule (salescrm-cloudfunction) first.
2. **Secret:** `firebase functions:secrets:set SALESCRM_EIFLIX_KEY --project starlabs-test` (the token, once).
   Create it **before any deploy from this branch**, in every project you deploy to (including `staging`): the
   secret is declared when `user_registration.js` loads, and the CLI may ask for it even when deploying other
   functions. A project with no CRM (staging) can hold any placeholder value; nothing is sent there.
3. **Switch:** create the CRM pipeline "EiFlix sign-ups", then `classify/eiflixcrm` = `{ enabled: true,
   pipelineid: "<its id>" }` in the EiFlix project. Leave `enabled: false` to deploy dark.
4. Deploy `verifyEmailOTPNewUsers`, `eiflixAffiliateSignupToCrm`, `eiflixAffiliatePaymentToCrm`.
5. Sign up through an `?ref=AH-…` link on the test web app → `affiliate.crm.status: "sent"` on the user doc, the
   order in the CRM's `funnelpurchases`, the lead in "EiFlix sign-ups" with no AI call, the person locked to the
   affiliate. Then pay → `affiliate.crmpayments.<pay_…>.status: "sent"` and the order `paid`.
