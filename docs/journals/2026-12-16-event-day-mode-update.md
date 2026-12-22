# 2026-12-16 — `productNextModeUpdate`: participants not moving to event mode on the event date

**Status:** fixed on `fix/event-day-mode`. Tested on the Firestore emulator only. Not deployed.

## What went wrong

1. **Wrong day.** The job runs at 12:05 AM IST, but the server clock is UTC, where it is still the
   previous day. `setHours(0,0,0,0)` therefore built yesterday's window. Event dates are stored as
   5:30 AM IST (00:00 UTC), so they were picked up one night late.
2. **Crash.** Event dates were looked up through `data["eventref"].path` on the `event collection` and
   `queue generation` documents. None of them has an `eventref` field, so the first event participant
   threw `Cannot read properties of undefined (reading 'path')` and the whole run was lost. This
   happened on the 19 Nov 2026 run; 7 records are still stuck from it.

Participants added on the event day looked fine because `participantproduct.js` puts them straight into
the event mode. Everyone added earlier depended on this job.

## Why it is built this way

- **`istDayStart`** works out the Indian calendar day. Do not use `setHours` / `getDate` for "today" here.
- **New dates are still saved as 5:30 AM IST**, and count from the scheduled date, so a late pick-up
  does not push the rest of the participant's schedule back.
- **7-day look-back.** Makes up for a failed night. It also covers the switch-over: the old job stopped at
  5:29 AM IST, so without it the records due later on the release day would be skipped.
- **Not longer than 7 days**, so old stuck records (such as the finished November event) are not moved
  silently. Those need a person to decide.
- **One bad record is logged as an error and skipped.** Look for `Next mode update failed`.

## Pending

- Release, then check the next night's log line: `Due … Moved … Failed …`.
- Decide what to do with the older stuck records.
