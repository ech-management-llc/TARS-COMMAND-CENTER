# `data/` — frozen market fallbacks (and the board's stub files)

## The two market snapshots are frozen fallbacks

`REVENTURE_LATEST.json` and `CENSUS_VACANCY_LATEST.json` were pushed here **by hand on
2026-06-05** (a one-time mirror of a 2026-05-17 scrape). **Nothing refreshes them**: there is no
push pipeline, no scheduled Action and no fetch script for these files, and none is planned.
They stay frozen at that date.

## Live figures come from the Foundation Layer API

The market cards read live figures from the FL API host feed: `GET /api/market/indicators`
(and the other `/api/market` routes). On the host, one market pipeline fetches FRED rates and
Census ACS vacancy into the database, with its own self-checks and stale flags; the API's
scheduled-jobs runner is what runs that fetch, and it is switched off until the owner turns it
on.

The board falls back to the two files above only when the API answered and has no figure for a
series, and every such figure is labelled as a **snapshot** on the card (see
`shared/fl-home-market.js`), so a frozen number is never shown as a live one.

## Public repo rule (TD-008)

This repo is public. Anything committed here is market data only: NO secrets, NO PII, NO ECH
entity financials.

## The other files

The `STUB_*.json` files are stub data and default tile settings read by other tiles; this note
does not cover them. `DEALCHECK_PORTFOLIO.json` is not committed (`app.js` reads it only when
`window.FL_SNAPSHOTS_DEALCHECK` is set).
