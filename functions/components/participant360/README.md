# participant360 — read-only participant lookup tools

22 tools that answer "what is going on with this participant" from the collections the Cloud
Functions already maintain. One HTTP function for Angular / Postman / QA; the same handlers are
exposed as a Messages-API tool registry for an AI support agent.

```
GET  /participant360                          tool catalogue (no auth)
GET  /participant360/resolve/{email|phone|id} { ok, profileid, email, name }
GET  /participant360/{tool}/{participantid}?limit=20&since=ISO[&<filter>=…]
     Authorization: Bearer <Firebase ID token>   caller must hold admin | ah | developer
```

Response (every tool, locked shape):

```json
{ "ok": true, "version": 1, "generatedAt": "ISO",
  "data": { "summary": { "headline": "…", "…": "…" }, "counts": { "total": 0, "returned": 0, "…": 0 }, "items": [ ] } }
```

`summary`, `counts`, `items` are the static keys; their contents are tool-specific. Reserved:
`summary.headline` (one-line string for the agent), `counts.total` (how many exist), `counts.returned`
(= `items.length` after `limit`), `items[].kind` when a tool mixes record types. `runTool()` rejects any
tool result that breaks this shape.

Headline dates are the IST calendar day (`envelope.toDay`, T12 `6e997e8`, 2 Dec); data fields stay ISO timestamps.

| Tool | Filter | Reads |
|---|---|---|
| purchase | — | participant metadata, participantjourneyproduct (`participantproducts[]` → enrollments), participantsproduct, journey/products/package. `summary.eligibleProducts` = the basis journey's `addonproducts[]` / `journeyupgrades[]` (free-text, no eligibility rules exist) matched by name to products / journey and to the participant's enrollments. `summary.journeyFamily` = BiG / LYL / CPM / FTM / uP / other from `journey.atcmodel` (the program the app's B!G screens and coach tiers use), else the journey name (journey `type` DFU / NDFU / Eco system returned as-is) for reply wording. `approval` per journey = salesleads.`initialpaymentapproved` via `salesleadsref` (only that flag is read). Per product, the shared date rule (`delivery.js`): `planMonth`, `deliveryDate` (eventref), `planMatchesEvent`, `effectiveDelivery`; `summary.planEventMismatch`. `summary.participant` / `eiflixRestricted` = same active rule as eiflixAccess / contentLookup (customerstatus ≠ active → restricted) **`summary.programCheck`** (was the programCheck tool, #11988 CPM shown as B!G; logic in `bigCheck.js`, program rule in `program.js`): program = `summary.journeyFamily` (one rule) + 7 B!G `markers` (`present`, `detail`, `effect`): activejourney_big / lastcompletedjourney_big (B!G participant lists), purchased_big_journey, big_cohort_member (big cohorts `participantidlist` has the profileid / `members` has the uid), big_invitation, arena_participant, big_messages (email archive + notificationrecord, B!G-titled only). Sales record: salesleads where `profileid`, **allow-list only** (`LEAD_FIELDS`: journey, journeytype, purchaselabel, status, dates, salesperson name, upgrade / downgrade links — no amounts, contact, billing or notes) → `soldProgram`, `salesVsSystem` match / mismatch / unknown, `downgradeRequests` (`pending` = not rejected, not applied). `verdict` big_journey_assigned / non_big_with_big_markers / no_big_markers / unknown_program + `nextStep`. The B!G level map (mapatcmodeltobiglevel, hidden) is never read. With no journey purchase but participant metadata or a sales lead, the empty envelope still carries `journeyFamily` + `programCheck`. **Watson vs StarLabs (2 Dec):** `programCheck.watsonProgram` = the Watson endpoint's current live journey purchase (finance's rule: newest, not cancelled, role journey), program from its free-text label; `watsonVsSystem`, `watsonVsSales`, `programsCompared` { system, sales, watson, allAgree }; nextStep says which side to correct. Endpoint not configured / no record -> said, never guessed. **Tool fixes (2 Dec, T1/T10 `9063fe5`, T6 `fb16f04`):** `summary.bigCheck` — B!G matched as "B!G" or the whole word BIG / BiG (no false hits inside words); `bigPurchases` counts live journeys only (`pastBigPurchases` the rest); `journeyConsistency` (several live journeys, `activejourney` not set); a downgrade lead counts only when its from-journey is `downgraded`; arena participations resolved to their program (queue → arena event → product `atcmodel`) and marked BiG only when the program is. #11713: each journey carries `orientationstatus`; `summary.onboardingLocked` / `onboarding` = the app's onboarding lock (home.dart:432-463: exactly one journey purchase, journeystatus null or "initiated", orientation not completed / cancelled, a `journeyonboardingdetail` doc for the journey) with the failed conditions; null when the config could not be read. |
| finance | `issueText` | **Source order (2026-11-23):** Watson HTTP endpoint (`watsonApi.js`, param `WATSON_FINANCE_URL`, POST `{email, profileid}` → `{participant, purchases, payments, schedule}`) header `x-api-key` = secret `WATSON_FINANCE_KEY`; the endpoint is `getParticipantFinance` in watson-cloud-functions (`functions/participant-finance.js`), which adds schedule `status` (paid / overdue / upcoming / cancelled) + `installmentno` with Watson’s cumulative rule and returns `emipause` → `summary.emiPauses`; cancelled payments never count as paid → if not configured (URL or key missing) / failed / 401: participant metadata. finance does **not** read the Watson Firestore directly (systemBilling still does, with `WATSON_SERVICE_ACCOUNT`). A 404 / `participant: null` = no Watson record (no further fallback). `summary.watson` = `{via: http | null, status: ok | not_found | not_configured | error, error, ms}`. Watson (joined by **email**): Participants (`pp_*` = EMI plan + totals), ParticipantPurchases (`fee` + `gst` = `gross`, `product`, `purchasestatus` active / upgrade / downgrade / addons / cancelled, `purchasetype`, `installmentstartmonth`), ParticipantPayments (`receipt` + `fee` / `gst`; no purchaseid → allocated only to a single live purchase, else `unallocatedPayments`), Payment Schedule (fields still to confirm). Plus participant metadata `financialstatus` / `financedata` (next EMI) — returned even when Watson is not configured. **participant metadata** (#11942): `financialstatus` → `financialBranch` (regular · locked · payment_completed = `fully paid` or balance < 100 · not_covered = defaulted / late / discontinued / banned); totals from `pp_totalpurchasevalue` / `pp_totalpaid` when Watson has no record (`totalsSource`), balance = value − paid, `fullyPaid` (< 100, the app's rule); full `financedata` (paymentstatus missed / extrapaid, lockedemi, revivedreceipts, paymentmap, paymentday, customerstatus) → `summary.nextEmi`; consumed / active / available products (+ gifts / addons / bonus) and the subscription window. Filter `issueText`: a stop / pause EMI request adds team action `review_emi_pause` (finance team, subject to approval); also `finance_review_status`, `follow_up_missed_emi` — reported only. EMIs left: Watson `pp_installmentsdue`, else `installmentsRemainingEstimate` = balance ÷ EMI rounded up (only when totals are known) → `installmentsRemaining {value, source}`; EMIs paid stays Watson-only. `lastPayment {amount, date, source}`: newest paid Watson payment, else the `financedata.paymentmap` entry for `lastpaymentdate` (current period only, IST day), else null. Per purchase `role` (journey / addon / upgraded_from / downgraded_from / cancelled — an upgrade stamps "upgrade" on the OLD purchase, a downgrade stamps "downgrade" + cancelled on the OLD one) and `program` (family from the free-text product label; Watson stores no journey id). `summary.currentPurchase` = newest live journey purchase (not an add-on) **Tool fix (2 Dec, T9 `62f84da`):** value and balance are EXCL. GST (`pp_balance = value − ceil(initialpayment / 1.18)`, create-watson-profile:1452), EMIs INCL. GST → EMIs-left estimate = ceil(balance × 1.18 / EMI); headline says "excl. GST"; `summary.amountsBasis`; `statementAvailable: false`; `emiPauses[].pausestatus` + `kind` emipause | emiskip (Watson service.js:624); team action `review_emi_reschedule`. |
| activeProduct | — | participantsproduct (raw status + every statusdate; `summary.statusBreakdown`; active = `ACTIVE_STATUSES`: `ongoing` then `initiated`, operator decision 2026-11-06), participantdeliverysequence, deliverables, event participation request, event collection / queue generation. Per product: `tentativestart` / `planMonth`, `deliveryDate` (eventref), `planMatchesEvent`, **`effectiveDelivery`** (event dates when approved for an event, else the plan month — shared rule `delivery.js`); each deliverable's `event` (the request its `fileref` holds: event, dates, attendance from the request status, `inDeliveryNow` = deliverable ongoing). `nextAction` follows the event for event / queue products: attend on <date> · at the event now · event over — attendance not marked · did not attend · event attended — continue; awaiting approval / in queue until approved. Summary: `currentEffectiveDelivery`, `inEventDeliveryNow`, `eventDeliveriesNow`, `nextActionDetail` **2 Dec:** `since` keeps products whose status (else plan date) changed on/after it, plus the current one; `counts.ready` removed (a deliverable status), `counts.other` for unknown statuses. **Tool fix (2 Dec, T7 `c7d704c`):** channel from the current delivery step / deliverable `type` (appointment, form, report, queue, event, fieldwork — participantproduct.js:80-100), not `deliverymode` (that holds the mode name, e.g. Priority Mode): `channel`, `channelSource`, next actions `fill form "<label>"` / `awaiting report`; `deliveryListMissing` (activated, no steps and no deliverables); IST days. |
| journeyPlanning | — | participantsproduct (`tentativestart` = plan month, in IST — set by coaches in Angular or the participant in the Flutter planner, setter not stored; `participanttentativedate` = the participant's own preferred date from the app; `eventref` → event collection / queue generation dates = exact `deliveryDate`, `summary.nextDelivery` with `dateSource` event | planMonth; `planMatchesEvent` per product = plan month equals event month — approving an event sets eventref but never updates tentativestart — mismatches in `summary.planEventMismatch`. **`effectiveDelivery`** per product = THE date to use (operator rule): approved for an event → the event start / end; not tied to an event → the plan month; plan ≠ event → event wins, `planOutdated: true`. Months, `nextPlannedProduct`, `nextDelivery`, `isOverdue` and `unplannedProducts` all use it), participantplanning (monthly content + `lasteditedon` / `lasteditedby`), content analytics + episodes (LIVE `liveProgress` per planned playlist: series / Solar Voice `sequence[]`, general content item; month `contentProgress`), participantdeliverysequence, productToDeliverySequence (steps of not-yet-activated products), products / package / profile_data names **Tool fix (2 Dec, T8 `3bce2da`):** plan entries carry `completed` (the Flutter app's finished-playlist key, written while she plays — AppServices.dart:1481-1566) next to Angular's `completedplaylist`, and `playlistCompleted` (either key); headline days IST. |
| forms | `status` | `firestore-forms`/formsByClient, quizbyclients |
| appointment | `status` | appointments (bookedby as string or ref), appointmenttype, openviduroom **2 Dec:** video rooms looked up for every appointment (chunks of 30). **Call notes (2 Dec):** `summary.notes` = `onboardingReports` (participantjourneyproduct.onboardingreport + log + opportunities, also on the onboarding appointment as `items[].onboardingReport`), `generalNotes` (participant metadata.generalnotes with writer names), `journeyChange.mentioned/where` (Upgrade opportunity or upgrade / downgrade / change of journey in the text). Coaching calls store no notes of their own. |
| queue | — | queue_token, queue stage log, queue activity log, live assignment (status/stage/pairing only), cohorts queue planner **2 Dec:** activity read by `profileid` (whose activity; `participantid` is the token owner, the partner in a paired session — fallback for rows without profileid); each activity goes to ONE token (`sourceref` stage log → token, else the token entered before it; `linkedBy`); `since` filters items by last stage change; `counts.completed` = raw completed / delivered tokens. |
| events | `kind` | event participation request, event collection / arena events, e-ticket eligibility, arena e-ticket log (QR scans, informational), biginvitation, arena participant, event zones, participantsproduct + deliverables, participant metadata.productevent. Operator rules (#11929): **attendance = request status** attended / unattended only; approved + ended without it = `not_marked` ("approved, attendance not marked" — never say attended); never approved + over = `none`. **In an event delivery now** = the deliverable whose `fileref` holds the request is `ongoing` (completed = attended) → `items[].delivery`, `summary.eventDelivery.current`. **Delivery date** = the linked event's start / end → `summary.eventDelivery.nextDelivery` (earliest linked, not-completed, not-over). `summary.productEvents` = productevent `{productid: [attended eventid]}`; `summary.metadataMismatch` when it disagrees with the status **Zone (2 Dec):** `items[].zone` / `summary.nextEventZone` = `status` submitted (event participant zones, `{profileid} - {eventid}`: selectedzone, addedflow) | derived (not submitted: the event zone whose `cohorts[]` holds one of her B!G cohorts) | conflict (several zones, `candidates`) | not_in_any_zone | no_zones. Before: the event's first zone, whoever's it was. **Tool fix (2 Dec, T2 `e2c5073`):** `nextDelivery` = the first open event delivery that has not ended (no past fallback); `inDeliveryNow` only while the event is running (`ongoingAfterEvent` when the deliverable is still ongoing after it); `revoked` and `attendance_state: no_show` (unattended) recognised; `attendedAt` from the latest statuslog "attended" entry; `eventDelivery.overNotCompleted`. |
| calendar | `calendarKind` | upcoming entries (listed for everyone): event collection (+ arena events parts, `addtocalendar != false`; each part still to come carries THIS participant's eligibility verdict — see below; parts already over: `isPast`, no verdict), workshopcampaigncalendar (`showinapp` and not `deleted`; type/location names from newusertags), queue generation. Not the appointment calendar (/mycalendar → appointment) |
| communication | `channel` | wati logs (by phone), email logs (by email), notificationrecord (profileid[]), notifications/{uid}/logs, FCM_token **2 Dec:** `counts.seen` (seen in-app messages). **Tool fix (2 Dec, T1 `9063fe5`):** email archive read by `profileid ==` and `array-contains` (deduplicated). |
| recommendation | — | recommended mix playlist (`expiredate` → isExpired / daysLeft; `delete: true` left out). `list[]` of a curated playlist holds CONTAINERS (series / solar voice playlist / content_urls), expanded per playlist into `contents[]` (kind, name, exists, every episode / track / item with progress) and `contentNames[]`; old episode-id lists still work. Content analytics (progress), episodes, solar voice audios, procedure_recommend. **Access from both sides**: buffermix archive (`profileid[]` array-contains = who may access) joined with the participant copies (`bufferdocref` + `type`) -> `summary.access` (accessibleNow, expired, assignedNotCopied, copiesNotAssigned, outOfSync) and `items[].access`; master types with no copy become `kind: assignedNotCopied` items (contents + progress, not visible in the app) **Expiry in IST (#11646):** the date picker saves midnight IST ("5 Dec" is stored 2026-12-04T18:30Z); `expireDayIst` = the day picked, `lastDayIst` = the last day access works — replies use these, never `expiredate.slice(0, 10)`. **2 Dec:** `since` filters items by date; `summary.viewingRowsCapped`. **Tool fix (2 Dec, T3 `85fa998`):** expiry by IST day — `lastDayIst` = the picked day, shown THROUGH that day, `daysLeft` counts it; `appVisible` / `appHiddenReason` = the app's own rule (copy `date` within 2 months, home.dart:547-566) → `summary.access.hiddenByAppDateWindow`, headline "NOT shown in the app". |
| eiflixAccess | — | participant metadata (`tier[]`, journey, `consumedproducts`), tier access config (rules re-evaluated exactly like eiflix-tier.js → expected tier + mismatch), tier, big aggregate level, series (`tier[]` ∩ current/expected tiers; progress per series from `sequence[]`), content analytics (raw views), episodes, recommended mix playlist (with expiry). `summary.eiflixRestricted` + `summary.participant` (non-active = restricted, same rule as contentLookup; no team actions then); `summary.supportGuidance` = `tier.customersupport[]` of held tiers; `summary.teamActions` (correct_tier, extend_playlist) are REPORTED only. Never writes the tier or a playlist **2 Dec:** `correct_tier` says no screen sets one participant's tier (fix the rule / series tier, or a source change re-runs it); `isActiveSubscriber` follows `customerstatus` (journey only when it is missing), `hasActiveJourney` added; `since` filters view rows; `summary.viewingRowsCapped`. **Tool fix (2 Dec, T5 `8aacd13`):** free series (`type == 'free'`) loaded, `free` / `accessBy`; restricted (not active) headline lists what stays open (free series, live recommended playlists); tier-fix note warns the bulk re-run drops B!G-level tiers (eiflix-tier.js:222). |
| contentLookup | `contentName` | find content BY NAME: series (whole catalogue, any tier), buffermix archive (master curated playlists, by title or containing a matched series; `profileid[]` = assigned), the participant's recommended mix playlist copies. Access verdict from the participant's COPIES (what the app shows; same per-type rule as recommendation): via_playlist_active / eligible_by_tier / assigned_not_copied / via_playlist_expired / locked / not_found; `expiresOn` = copy expiry. **Non-active participant (customerstatus ≠ active) → `restricted_inactive`** (operator 2026-11-18; eiflix-tier.js still gives them a tier from lastcompletedjourney), underlying verdict in `accessIfActive`, no access team actions. `summary.participant` = customerstatus / journeys, tiers + rules that unlock it, progress, setup checks (series without tier / episodes, missing episodes, no video URL, deleted / expired / empty playlist, assignment not copied, expiry or delete out of sync) and team actions (grant_playlist, create_missing_copy, extend_playlist, correct_tier, fix_content_config); big level rules show level names — reported only **Expiry in IST (#11646):** the date picker saves midnight IST ("5 Dec" is stored 2026-12-04T18:30Z); `summary.expiresOnIst` = the day picked, `summary.lastDayIst` = the last day access works — replies use these, never `expiredate.slice(0, 10)`. `grant_playlist` = create a NEW curated playlist for the participant (Participants Analytics → map recommended playlist to participant): a copy is made only when a playlist is created, so adding them to an existing one does nothing. **Tool fix (2 Dec, T3/T4 `85fa998`):** copy liveness = the app rule (`appViewOf`); `accessLastDayIst`, `via_playlist_hidden_old_date` (+ team action `recreate_playlist`), `free_series`; open while not active: not_found, via_playlist_active, free_series. |
| content | `type` | content analytics, episodes, participant workshop **2 Dec:** plays and workshops filtered separately (workshops always listed, `since` on their own dates, undated kept); dead `tier` fields removed; `summary.playsCapped` when the 1,000-play cap is hit. **Tool fix (3 Dec, W2, #12018):** also reads `workshop participant enrolled`; workshop `name` = `detailpage.title` (the app copies the config title there), `status` = enrolled | enrollednotstarted from the enrolment doc (+ `statusSource`), `enrolledAt` = `enrollmentdate`, `workshopStartedAt`, `workshopcategory`, `evergreen`; `enrollmentDocMissing` / `participantWorkshopMissing` (half-written enrolment) in items and counts. Not an eligibility check. |
| workshop | `workshop` (doc id or part of the title), `includeInactive` | workshopconfiguration, participant metadata (`activejourney`, `tier[]`, `customerstatus`), profile_data (`workshoponly`), workshop participant enrolled + participant workshop, journey / tier (names) **New (3 Dec, W1, #12018):** mobile-app enrolment check mirroring Flutter `workshopenrollment.dart` — visibility (`active` / `testmode` + `testusers` / `workshopcompleted`; testmode hides even an active workshop from non-test users), Enroll button (`detailpage.workshopoverview` non-empty), then the gates in app order: 0 participant metadata present (else "Enrollment Failed"), 1 newusersonly, 2 the 4 detailpage dates (unless evergreen), 3 registration started, 4 registration not closed, 5 challenges, 6 journey (`activejourney` in `selectedjourneys`), 7 tier, 8 active participants (`customerstatus` missing or "active"); 6-8 skipped for `workshoponly`. Per workshop `verdict` already_enrolled \| eligible \| blocked \| not_visible \| unknown, `firstFailingGate`, `appMessage` (the exact dialog), `teamAction` (REPORTED only), dates + IST days, rules with names, `enrolment`, `links` (share / WhatsApp open the WEB app — different rules). Default list: active or test-mode workshops plus the participant's enrolled ones. Never enrols. |
| mode | — | participantsproduct (per-product mode / previousmode / nextmode / `nextmodedate` + overdue flag, `statusdate.*` mode dates, `participanttentativedate` (participant-set in the app) → expected Early Preparation / Preparation / Priority), products (`integrationdays` / `performancedays` / `extendedperformancedays` → integration period), product mode config (widgets + playlists per product + mode), participant metadata (participantmode; productmode[] names only as fallback), modes, participantmetadata exception |
| roles | `includeDenied` | profile_data.role_ref → users_roles, eisroles, dashboard (route ACL) |
| videoAsk | `kind` | arenavideoask, participantvideoask |
| evolutionMapping | — | liveevolutionmapping, evolutionmappingvideo, accelerated evolution level, participant AEL, evolutionwishlistlog **Access (2 Dec, #12009):** `summary.access.state` available | window_expired | not_made_live | disabled | never_enabled — the 48 h viewing window from `liveevolutionmapping/{profileid}.lastupdated` (make live, or the stage move to "In Evolution Mapping Activity"), `windowEndsAt(+Ist)`, `hoursLeft`; live video list matched by URL (titles); `summary.scopeEnhancement` (completed + when, current stage, in the EM stage) from queue_token + queue stage log; team actions re_enable / make_live / upload_videos. Videos are not enabled 48 h after Scope Enhancement: 48 h is the viewing window. **Tool fix (2 Dec, T11 `ef40318`):** state `live_not_saved` (videos listed, `live` null — Make mode hides the toggle) → `switch_live_on`; `summary.page.wouldShow` + blockers (participant web page needs the token in the stage with stagestatus "Approved" and tokenstatus "Active") → `check_queue_token`; `dataChecks` (liveDocMissingProfileid, deletedVideosStillLive → `check_video_list`). |
| systemBilling | — | Watson ledger (variant a — participant side), fetched from the **Watson HTTP endpoint exactly like finance** (`finance.loadWatson`; `summary.watson`); no endpoint / failure → empty envelope saying why. Built from finance.ledgerOf so every payment appears once (incl. unallocated). Org-side vendor billing (variant b): `components/cloud-billing.js` (Cloud Billing BigQuery export → Firestore) is written but not deployed, and no tool reads it yet |
| profileAuthentication | — | auth.getUser, profile_data, new_user_data, emailOTPs, timeline log, firestore_audit_log, FCM_token **Tool fix (3 Dec, W3, #12018):** `summary.appAccess` = the Flutter app gates on profile_data (home.dart): raw `block` / `enable` / `profileverified`, `logsOut` (block true or enable false → logout on every start, a reinstall does not help; a missing enable does not log out), `verificationScreen` (profileverified not true), `blockers`; headline says APP LOGS OUT / profile not verified. |
| crashes | `crashType` · `reportedAt` · `issueText` · `ticketNo` | **Crashlytics BigQuery export** (native crashes only; param `CRASHLYTICS_TABLES`) attributed **by device fingerprint** — the app sets no Crashlytics user id (operator 2026-11-18): the participant's `FCM_token` devices (model, manufacturer, OS version, app build) ↔ Crashlytics `device` / `operating_system` / `application` fields, grouped by `installation_uuid`, confidence high / medium / low from how many installs share the fingerprint (`summary.deviceMatch`, `items[].attribution`; a crash near the complaint raises it one step). **`app exception log`** = Dart errors tagged with profileid by the app (certain). Complaint match: `reportedAt` + `issueText` or `ticketNo` (this participant's `clientissue`) → `summary.match` heuristic verdict likely / possibly / unlikely related / no_errors_found with reasons. Never returns user fields, emails, device names; install ids shortened |

## Support playbook — content / playlist access (#11646)

1. `resolve` — email / phone → profileid.
2. `contentLookup?contentName=<what they asked for>` — verdict, expiry (from their copy), setup issues, team actions,
   and `summary.participant` (active or not).
3. `access === "restricted_inactive"` (participant not active) → `purchase` (+ `activeProduct`) for the last journey and how
   to restart; reply with the inactive message.
4. `recommendation` — every playlist they have, `summary.access` (accessibleNow / expired / assignedNotCopied per content
   type) and the other recommended content to share.
5. `eiflixAccess` — eligible series under the current tier + tier mismatch, for "what you can watch".

Never tell the participant access was granted / extended unless the team has done it: every team action is reported only.

## Viewing progress (one model — `progress.js`)

Used by recommendation, eiflixAccess, journeyPlanning and contentLookup. From `content analytics` rows
(`videoid`, `totaltimespend`, `lastwatchedtime` = seconds or Dart Duration string, `totalruntime`, `status`):

* **completed** = `status === "complete"`, or time watched / position reached ≥ 90% of `totalruntime`
  (fallback runtime: `episodes.duration`). `SHORT_ITEM_S` (0 = off) can ignore the flag on short clips like the
  admin Content Analytics screen does (60 s there).
* **inProgress** = anything watched or any position reached; otherwise **notStarted**.
* per item: `progressPct` (furthest of position / time ÷ runtime, capped 100), `lastPosition` (latest view),
  `furthestPosition`, `runtime`, `totaltimespend`, `lastWatched`, `views`.
* totals: `completedPct`, `startedPct`, `averageProgressPct`.
* all-time completed series: `participant content analytics/{profileid}.eiflixseries[]` → `completedAllTime`.
* curated playlist entries (series / solar voice playlist / content_urls) are expanded into their items.

## Event eligibility (`eventEligibility.js`)

Mirrors `participantBucket()` on the Angular Event Participation Confirmations screen (the only place the rule runs).
Config per event part: `arena events.eligibility` = `journeyid[]`, `cohortid[]` (big cohorts → `participantidlist`),
`customerstatus[]`, `productconsumption[]` (`productid`, `==`/`>=`/`<=`, `count` vs `participant metadata.consumedproducts`).
Owner = the part's product in participantsproduct with `status == null`.

* **active**: consumption or cohort fails → `not_eligible` · journey not allowed → `upgrade` · not owner → `addon` · else `eligible`
* **non active**: "non active" allowed and owner → `eligible` · journey allowed → `continuity` · else `upgrade`
* no metadata / other status → `not_eligible`. An active `queue_token` for the event is flagged `alreadyActiveInQueue`.
* Screen quirk kept: `customerstatus[]` is never checked for an active participant; reported as `checks.customerStatusAllowed`.

## Layout

```
participant360/
├── index.js        registry TOOLS[] · runTool() · toolDefinitions() · HTTP front door `participant360`
├── envelope.js     pure helpers + envelope(); no Firestore
├── bigquery.js     the ONLY file that queries BigQuery (crashes); table names validated, values as params, bytes cap
├── collection.js   frozen allow-list { KEY: { db, name } }, db ∈ default | forms | watson — the ONLY
│                   file that opens Firestore. There is no "atc" branch (test enforces it).
├── watsonApi.js    the ONLY file that calls Watson over HTTP (finance); contract in its header, WATSON_FINANCE_URL + secret WATSON_FINANCE_KEY (x-api-key), 8 s timeout
├── delivery.js     shared dates rule (plan month / event dates / effectiveDelivery) + deliverable → event request link
├── resolve.js      profileid | email | phone → { profileid, email, name, uid, phone }
└── tools/<name>.js one per tool: { name, description, input_schema, sources, handler, load, project }
                    project(raw, opts) is pure and unit-tested; load() fetches then projects.
```

## Setup

* **Crashlytics (crashes tool)**: (1) Firebase console → Integrations → BigQuery → Crashlytics, streaming on; (2) nothing in the app — crashes are matched by device; (3) `npm install @google-cloud/bigquery` in functions/; (4) param `CRASHLYTICS_TABLES` =
  comma list of `project.dataset.table` (realtime + batch tables, de-duplicated by event_id); (5) functions service account
  `roles/bigquery.jobUser` + `roles/bigquery.dataViewer` on the dataset. Until then the tool answers "not configured".
* **Watson**: set the secret once — `firebase functions:secrets:set WATSON_SERVICE_ACCOUNT` and paste the
  Watson service-account JSON. Without it `finance` / `systemBilling` return an empty envelope whose
  headline says so; every other tool is unaffected.
* **Indexes** the queries need (deploy will name any that are missing): `appointments(bookedby)`,
  `content analytics(profileid, logdate desc)`, `notificationrecord(profileid array-contains, date desc)`,
  `queue_token(profile_id)`, `queue stage log(profile_id)`, `event participation request(profileid)`.
* **Emulator**: not in `index.emulator.js` on purpose (that entry is the queue e2e gate). Add it there if
  the e2e hub gets a participant360 suite.

## Agent use

```js
const { toolDefinitions, runTool, toToolResult } = require("./components/participant360");
// tools: toolDefinitions()  → pass to messages.create({ tools })
// on tool_use:  const outcome = await runTool(block.name, block.input, { audit });
//               toolResults.push(toToolResult(block.id, outcome));
```

## Probing the test database (read-only)

```
node scripts/participant360/probe-all.js <profileid|email> --sa <starlabs-test key.json>          # all 22 tools -> probe-output/participant360-<pid>.json
node scripts/participant360/probe-purchase.js <profileid|email> --sa <key.json> --raw --out o.json  # one tool (default purchase) + raw docs
npm run p360:probe:all -- <profileid> --sa <key.json>     ·     npm run p360:probe -- <profileid> --sa <key.json>
```
Both share `scripts/participant360/probe-lib.js` (unit-tested in `test/unit/participant360/probe.test.js`): the key must be a
service account for an allow-listed project (`starlabs-test`, `starlabs-test-19`, `starlabs-cicd`); production / Watson / CRM
project ids are hard-denied; ADC env vars are scrubbed before firebase-admin loads. Exit 0 ok · 1 tool failure · 2 usage · 3 refused.

**crashes in the probe:** add `--crashlytics-tables <project.dataset.table,…>` (tables must be in the key's project; denied
projects abort). The BigQuery client is built from the SAME key (explicit credentials, never ADC) and only SELECT statements
pass. The key needs BigQuery Job User + Data Viewer on the export dataset. Without the flag, crashes reports "not configured".
```
node scripts/participant360/probe-all.js <profileid> --sa <starlabs-test key.json> --tools crashes \
  --crashlytics-tables starlabs-test.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME,starlabs-test.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID
```

**--coverage** (probe-all, no participant): how many native crashes the crashes tool can tie to a participant without a
user id — active participants (`participant metadata.customerstatus == active`) with a device model in `FCM_token`, and with
`--crashlytics-tables` how unique (model, OS, build) fingerprints are among crashing installs in the last `--days` (default 30).
Counts only (Firestore reads use select()); report in `probe-output/participant360-coverage-<project>.json`.
```
node scripts/participant360/probe-all.js --coverage --sa <starlabs-test key.json> --crashlytics-tables starlabs-test.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID
```

## Tests

`npx jest test/unit/participant360` — envelope helpers, every tool's `project()` on synthetic docs,
registry invariants, and the structural ATC fence. No emulator needed.

## Not yet confirmed on real data (read defensively, see spec §7 in the e2e hub)

formsByClient draft flag and key names · WATI/Postmark webhook statuses (delivered/read/opened/clicked)
· `tokenstatus` → derived queue status mapping · Watson payment `amount`/`mode` keys · VideoAsk payload
keys · event zone ↔ participant join.
