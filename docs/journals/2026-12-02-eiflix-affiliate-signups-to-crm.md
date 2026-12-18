# 2026-12-02 — EiFlix affiliate sign-ups and payments go to SalesCRM

**Branch:** `eiflix-affiliate-signup`. **Status:** built, unit-tested (84 green), **not deployed** anywhere.
**Merging this branch to `development` deploys it to `starlabs-test` at once** (see "Before merging").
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
| 1 | `verifyEmailOTPNewUsers` | New optional fields `affiliatecode`, `affiliateentryurl`, `affiliateworkshopid`, `affiliatecapturedat`, `utm` (a map of `utm_*` keys, as the web sends it), `fbclid`. Also read: `affiliateutm` / `affiliatefbclid` (the web's first build used those names) and top-level `utm_*`; any `utm_*` / `fbclid` still missing is read from the entry link's query. A valid code is stored on the `new_user_data` doc as `affiliatecode` + `affiliate` { code, how: "link", from, entryurl, workshopid, capturedat, utm?, fbclid? }. An invalid code is ignored. **Sign-up never fails because of these fields.** |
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
reached the CRM: `affiliatecode` set and `affiliate.crm.status` not `sent`. To send them again, see "Resending".

## Retries

- Network error, 5xx, **408, 409, 429**: 3 tries in the function (0 s, 2 s, 6 s). 409 is retried although it is a
  4xx: it is the CRM's "two requests raced, send it again".
- Still failing: the doc says `retrying` and the function throws; the trigger has `retry: true`, so Cloud Functions
  redelivers the event. Once the event is **6 hours** old (`MAX_RETRY_AGE_MS`) it is recorded `failed` and dropped.
  Any unexpected error follows the same age rule.
- **401** (bad key), **403** (key without `purchases:write`), **404** (no `crmApi` route: the CRM side not deployed
  yet) and a **400 whose `fields` name the pipeline** (wrong `pipelineid` in `classify/eiflixcrm`) are mistakes only a
  fix on our side ends. Each event tries once (no 2 s / 6 s retries), records `retrying` and throws, so Cloud
  Functions redelivers it until it is 6 hours old. **A fix within 6 hours sends every sign-up of that window.** The
  switch is read on every delivery, so a pipeline id fix needs nothing else. A key fix is `secrets:set` **plus a
  redeploy of the two triggers** (a function keeps the secret version it was deployed with).
- Any other 4xx is final (`failed`). Exception: a 400 whose `fields` name the phone is sent once more **without the
  phone**, so a number the CRM can't read never loses the lead (`phonedropped: true`).

## Resending

`scripts/eiflix-affiliate-resend.js` (repo root) sends again, through the triggers' own handlers, every affiliate
sign-up whose `affiliate.crm.status` is not `sent` / `skipped` (failed, off, retrying, or never written) and every
payment in `affiliate.crmpayments` not `sent` (re-read from `workshoppaymentlog/<paymentid>`): the sign-up first,
then its payments. Use it after a fix that came later than 6 hours, or for sign-ups made while the switch was off.
Dry run by default; `--send` sends. A failure is recorded `failed` (nothing redelivers it); run it again.

```
gcloud auth application-default login
node scripts/eiflix-affiliate-resend.js --project starlabs-test [--since 2026-12-02T00:00:00Z] [--doc <new_user_data id>]
SALESCRM_EIFLIX_KEY="$(gcloud secrets versions access latest --secret SALESCRM_EIFLIX_KEY --project starlabs-test)" \
  node scripts/eiflix-affiliate-resend.js --project starlabs-test --send
```

Only `starlabs-test` and `fir-sample-aae4a` are accepted; `--send` on `fir-sample-aae4a` asks you to type `PROD`.
Safe to repeat: the CRM keeps one order per orderid, and a sign-up whose payment already went is skipped here
(`paid_first`) and refused by the CRM (`result: unchanged`).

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

## The affiliate's email and profile id (2026-12-17)

`new_user_data.affiliate.email` = the email of the affiliate who owns the code. EiFlix knows only the code, so it comes
from the CRM's answer to the sign-up (`affiliate: { email }`, POST /v1/purchases) and `eiflixAffiliateSignupToCrm` saves
it in the same write as `affiliate.crm`: a few seconds after the account is made, not at creation. Left out when the CRM
sends none: no affiliate has the code, or theirs is archived (archiving empties the CRM's `affiliates.codes`). The
resend script does not add it to older sign-ups (it skips what is already `sent`), so the 9 users of active affiliates
were filled by a one-time script on 2026-12-17; 5 users of archived affiliates (AH-NANDAK-QMS, AH-NAVEEN-SFG) were left
without. Needs the CRM's `crmApi` of 2026-12-17. The app reads this doc, so the signed-up user can technically see the affiliate's email.
Deploy: `firebase deploy --only functions:eiflixAffiliateSignupToCrm --project fir-sample-aae4a` (no `--force`:
the CLI asks about the retry policy only the first time a function gets one). Local test: `functions/test/unit/eiflix-affiliate-email.test.js` (5, gitignored).

`new_user_data.affiliate.profileid` = the affiliate's OWN EiFlix profile id (the user's is the doc id), from the same
answer. Saved only when `participant metadata/{profileid}` exists: for some affiliates the CRM made the id itself (2 of
13 on 2026-12-17), and that id is nobody here. A failed check leaves it out and never fails the sign-up. The same 9 users
were filled. Deploy order as for the email: the CRM's `crmApi`, then this function.

## Sign-ups without a code → Customer.io referralsegment (2026-12-18, later)

`signupThenSegment`: after the CRM step, an affiliate sign-up goes to `classify/eiflixcustomerio.affiliatesegment` (as
before) and any other to `referralsegment`, with `{ name, email, phone: +<countryCode><phonenumber>, referredby }`.
`referredby` = the name of the EiFlix user in `refferedprofile` (friend referral; `participant metadata`, else
`new_user_data`), "" when nobody referred them (1 of 140 sign-ups in the week to 2026-12-18 had one). Once per sign-up,
skipped without a URL, a Customer.io error is only logged. About 20 a day. Older users: a one-time send after the
deploy (users created before it). Deploy: `firebase deploy --only functions:eiflixAffiliateSignupToCrm --project
fir-sample-aae4a`. Local tests: `functions/test/unit/eiflix-affiliate-segment.test.js` (10).

## Backfill: older users → the CRM (2026-12-18, later)

`scripts/eiflix-affiliate-resend.js --never-sent` sends every new_user_data user whose sign-up never reached the CRM (no
`crm`, no `affiliate.crm`) through `handleSignup`, oldest first: affiliate users to `pipelineid`, the rest to
`newuserspipelineid`, with eiflixmetadata (the doc as it is then), no Slack for non-affiliates, no AI call. Options:
`--limit N`, `--skip-moved` (users with `movedtoexist: true`; the user: never send those), `--skip-inactive`,
`--concurrency N` (default 4), `--verbose`. A dry run prints counts. On 2026-12-18: 1,759 never sent, all without a code;
82 moved to profile_data; so 1,677 with `--skip-moved`. Needs the CRM change of 2026-12-18 deployed first (leads dated at
sign-up, persons not marked active now). Run: `gcloud auth application-default login`, then
`SALESCRM_EIFLIX_KEY="$(gcloud secrets versions access latest --secret SALESCRM_EIFLIX_KEY --project fir-sample-aae4a)"
node scripts/eiflix-affiliate-resend.js --project fir-sample-aae4a --never-sent --skip-moved [--limit 10] --send`.
Local test: `functions/test/unit/eiflix-resend-never-sent.test.js` (6, gitignored).

## Two pipelines: affiliate sign-ups and New Users (2026-12-18, later)

The user split the sign-ups: affiliate sign-ups in one pipeline, every other EiFlix sign-up in another.
- CRM pipelines (names are stored lower case by the CRM): `oWWdIpD86ce7qYtZn07g` renamed "eiflix sign-ups" →
  **"eiflix affiliate sign-ups"** (affiliate sign-ups and their payments); new **"eiflix new users"**
  `Ce4mfWaKZ1A4PpHV8Hrt`, made with the CRM's Duplicate (same 15 stages and ids, owner, visibility; AI calls and the
  new-lead Slack message off).
- `classify/eiflixcrm` = `{ enabled, pipelineid: oWWdIpD86ce7qYtZn07g, newuserspipelineid: Ce4mfWaKZ1A4PpHV8Hrt }`.
  `signupPipeline()` picks `pipelineid` for a sign-up with an affiliate code and `newuserspipelineid` for any other;
  a missing one means that sign-up is recorded `off` (no fallback to the other pipeline).
- Non-affiliate leads still get `noslack` from the CRM (the user: they never post to Slack, whatever the pipeline's
  setting).
- The 2 non-affiliate leads made before the split (Arun Test, prakkash nt) were moved to "eiflix new users" the way the
  CRM moves a lead (pipelineid + a leadshistory snapshot, login `system`), with their sign-up orders' pipelineid.

## Every sign-up → the CRM, with eiflixmetadata (2026-12-18)

`eiflixAffiliateSignupToCrm` (name kept, it is deployed) now sends EVERY new_user_data doc, not only affiliate ones: the
same pending sign-up order, the same pipeline (`classify/eiflixcrm`), plus `eiflixmetadata` = the doc as it was created
(`jsonValue`: times as ISO, references as paths). The CRM keeps it on the person and the lead, once.
- **Without an affiliate code:** the outcome is `new_user_data.crm` (no `affiliate` map is made for them), no affiliate
  email / profile id, no Customer.io post, and the CRM makes the lead with `noslack` (Slack for affiliate sign-ups only).
  The order's workshop is the one in `completeurl` (`/web/workshop/<id>`, also when the link ends in WhatsApp's `*` or
  a `.`), else `eiflix-<uid>-signup`. An affiliate sign-up keeps its old rule (the link's workshop, no fallback).
- **eiflixmetadata** leaves out this module's own fields (`crm`, `affiliate.crm/crmpayments/email/profileid`).
- **Resend:** `scripts/eiflix-affiliate-resend.js` now also resends a sign-up without a code whose `crm` is `failed`,
  `off` or `retrying` (never older users the trigger never saw); its eiflixmetadata is the doc as it is then.
- **With a code:** as before (`affiliate.crm`, email, profileid, Customer.io), plus `eiflixmetadata`.
- **Payments** are still sent for affiliate users only. **Older users:** not sent (a script later).
- **Deploy the CRM first** (`crmApi` + `leadsassignroundrobin`), then
  `firebase deploy --only functions:eiflixAffiliateSignupToCrm --project fir-sample-aae4a`.
- Local tests: `functions/test/unit/eiflix-every-signup.test.js` (10) and `eiflix-resend-every-signup.test.js` (2),
  gitignored. Reviewed (3 lenses + verify) on 2026-12-18.
- **Deploying from a working tree with other people's uncommitted changes** ships them too: index.js loads every
  component, so a half-done file can break this function. Deploy from a clean checkout of what is pushed.

## New affiliate sign-ups → Customer.io (2026-12-17)

`eiflixAffiliateSignupToCrm`, after its CRM step, posts `{ name, email, phone, affiliatecode, affiliateemail,
affiliatename }` to the webhook in `classify/eiflixcustomerio` → `affiliatesegment` (`api` in the same doc is
`workshopenrolledwatti`'s). Only users with an affiliate code. `phone` is `+<countryCode><phonenumber>`; `affiliatename` is
`participant metadata/{affiliate.profileid}.name`. It runs after the CRM because the affiliate's email and profile id come
from the CRM's answer; both are "" when there are none. Once per sign-up: a CRM retry stops before it, a repeated event
is skipped. No URL: skipped. A Customer.io error is logged and not retried. The resend script does not send it.
Deploy: `firebase deploy --only functions:eiflixAffiliateSignupToCrm --project fir-sample-aae4a`. Local test:
`functions/test/unit/eiflix-affiliate-segment.test.js` (6, gitignored).

## Forms → SalesCRM (2026-12-04)

In `workshopFormsSubmission` (`components/communication.js`), first thing, before its `workshopref` check:
`sendFormToCrm` sends a `formsByClient` form to SalesCRM when
1. its `formid` is in `classify/formstocrm` → `formsid` (array of formid strings): for EVERY user, workshop form or
   not; the contact comes from `profile_data`, else `new_user_data` (`getProfileData`); or
2. `new_user_data/{profileid}` exists: ANY form of an EiFlix user, workshop form or not (2026-12-18, since every
   EiFlix sign-up is a CRM lead; until then only workshop forms of users with an affiliate code).

It POSTs `https://us-central1-salesleadcrm.cloudfunctions.net/crmApi/v1/forms` with
`{ email, name, phone, formname, formid, submissionid: <formsByClient doc id>, answers: [{ question: fieldname, answer }] }`
and the CRM's "EiFlix-funnel" key (secret `SALESCRM_EIFLIX_FORMS_KEY`, set in `fir-sample-aae4a` only). Production
only (`commonService.production`). One try, result logged (`sendFormToCrm: form <id> (formstocrm | AH-…) -> SalesCRM <status>`);
a CRM error never stops the Slack message, which still runs for workshop forms only. The log says `(formstocrm)`, the affiliate code, or
`(eiflix user)`. Forms filled before 2026-12-18 are not sent (a one-time script could). About 18 forms a day (127 from
119 EiFlix users in the week to 2026-12-18). Deploy: `firebase deploy --only functions:workshopFormsSubmission --project
fir-sample-aae4a`. **Every functions deploy of this codebase now needs that secret in the target project**, so set it
(a placeholder is fine) in `starlabs-test` before deploying anything there. Local test:
`functions/test/unit/workshop-forms-affiliate-crm.test.js` (13, gitignored).

## Files

- **New:** `functions/components/eiflix-affiliate-crm.js` (both triggers, the body builders, the sender).
- **New:** `scripts/eiflix-affiliate-resend.js` (the resend tool; not deployed).
- **Changed:** `functions/components/user_registration.js` (affiliate fields in `verifyEmailOTPNewUsers`),
  `functions/index.js` (two exports), `functions-manifest.json` (regenerated: 172 functions, 90 triggers).
- **Tests (local only — `functions/test/` is gitignored):** `functions/test/unit/eiflix-affiliate-crm.test.js`,
  84 tests: code format, request parsing (incl. the web's exact `affiliateRegistrationFields` payload, both field
  spellings, and utm/fbclid from the entry link), body = contract, metadata cap, retries, 4xx (final vs. fixable),
  phone fallback, payment mapping, the paid-first guard, the resend script. `npx jest test/unit/eiflix-affiliate-crm.test.js`.

## Before merging (operator, test first)

**The merge is the deploy.** `.github/workflows/deploy-functions.yml` runs on every push to `development` that
touches `functions/**` and deploys **all** functions to `starlabs-test` with `--non-interactive`. Both new triggers
bind `SALESCRM_EIFLIX_KEY`; when a bound secret does not exist in the project, the non-interactive CLI stops the
**whole** deploy, so no function at all reaches `starlabs-test` until the secret exists. The workflow's "Run
workflow" button deploys the same way to `launch-your-legacy-development` (alias `staging`) and `fir-sample-aae4a`.

1. **Secret, in all three projects, before the merge:**
   `firebase functions:secrets:set SALESCRM_EIFLIX_KEY --project <project>` for `starlabs-test`,
   `launch-your-legacy-development` and `fir-sample-aae4a`. A placeholder value is enough to unblock a deploy; the
   real CRM token goes into `starlabs-test` (then `fir-sample-aae4a`) before the switch is turned on.
   `launch-your-legacy-development` has no CRM and sends nothing, so it keeps the placeholder.
2. **Switch off:** leave `classify/eiflixcrm` missing or `enabled: false` in every project until step 4. The
   deployed triggers then send nothing (each affiliate sign-up records `off`; the resend script can send them later).
3. **CRM first:** the CRM's `eiflix-signup-capture` branch (salescrm-cloudfunction) must be live in the CRM project:
   it holds the sign-up capture rule and the guard that stops a late sign-up from pulling a paid order back to
   pending (`crm-api-purchases.js` `updatePurchase`). This side's `paid_first` check covers only a payment that was
   already sent, not two requests at the same moment. Then make the CRM per-system key (system `eiflix`, scope
   `purchases:write`) on `salescrm-test-19` (later `salesleadcrm`), set it as the secret, and redeploy the two
   triggers so they pick up that version.
4. **Switch on:** create the CRM pipeline "EiFlix sign-ups", then `classify/eiflixcrm` = `{ enabled: true,
   pipelineid: "<its id>" }` in the EiFlix project.
5. Sign up through an `?ref=AH-…` link on the test web app → `affiliate.crm.status: "sent"` on the user doc, the
   order in the CRM's `funnelpurchases`, the lead in "EiFlix sign-ups" with no AI call, the person locked to the
   affiliate, and the link's utm on the lead. Then pay → `affiliate.crmpayments.<pay_…>.status: "sent"` and the
   order `paid`. A `retrying` / `failed` status names the CRM's answer in `error`; fix it within 6 hours, or resend.
