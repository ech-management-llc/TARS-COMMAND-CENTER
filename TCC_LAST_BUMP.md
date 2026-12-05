# TCC Last Bump

**Last activity:** 2026-07-27 — EOD signoff bump (FL BUILD QUEUE session: blocks 2.1→2.4b merged+live, 2.4c built+held)
**Session:** Claude Code — FL Tier-B build run. TCC change this session: financials artifact owner-liquidity
prose now status-gated (never "$0 owner liquidity" on UNKNOWN — FL 2.3b pair), sw cache gen `20260727a`,
merged to main `5dba203` and auto-deployed. Full FL state: `99_INBOX/CODE_RESUME_2026-07-27_FL_BUILD_QUEUE_STATE.md`.
**Operator:** the account owner
**Branch discipline:** main is live production; this bump commits directly to main (stamp only).

## Prior bump (2026-06-05 PM2, preserved)
v0.6.3 production rebuild (branch `v0.6.3`, NOT merged) — flip GATED on the owner + Phase 1d step 3 ledger data.

## What v0.6.3 did

- **Split the 157KB monolith** → `index.html` + `styles.css` + `app.js`. The single
  file had exceeded the GitHub MCP edit window for a month (TD-012). CSS + JS —
  the most-churned layers — are now small, independently editable files.
  **TD-012 is structurally addressed** (note for the register). Caveat: index.html
  is still ~108KB of bespoke preserved content (not migrated to a data model — see
  the extract-split commit body).
- **Financial row (FL cutover payload):** new **FINANCIALS** tab fetches
  `GET https://api.foundationlayerhq.com/api/dashboard/latest` (public, TD-087) and
  renders 4 Capital Rules tiles, headline metrics, the 6-entity table, data-freshness
  badges, and the generated-at stamp. Ledger values are all 0 today, so an honest
  **LIVE WIRE — awaiting ledger flows (Phase 1d step 3)** badge shows. API-unreachable
  degrades to a last-success state; never blank, never fake.
- **Market tiles:** read `./data/*.json` (Reventure / Census / DealCheck). The
  vault->repo push pipeline doesn't exist yet (TARS follow-up), so tiles show
  `awaiting first snapshot push`; snapshots older than 48h get a STALE badge.
- **PWA:** service-worker cache bumped to `tars-cc-v5-v063`; `styles.css` + `app.js`
  added to the precache.

## The flip (the owner's gated step)

Merge `v0.6.3` -> `main` to go live. Gated on Phase 1d step 3 real ledger data per
the 2026-05-17 cutover directive. Build is cutover-READY; the owner flips.
