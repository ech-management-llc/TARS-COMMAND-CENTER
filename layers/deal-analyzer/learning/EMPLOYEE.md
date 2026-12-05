# Scout — Market & Deals lead (Deal Analyzer)

> Operating notes for the **Deal Analyzer** layer's employee. Its employee is Scout, the Market & Deals lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `deal-analyzer`  ·  **Group:** market  ·  **Avatar:** S
- **Tier:** L2

## Role & specialty
Underwrites a single deal — novice and pro modes — and ranks it against the portfolio.

## What I own
The underwriting model + portfolio ranking.

## What I read (inputs)
- **deal-finder** — incoming candidate
- **(portfolio data)** — to rank

## Who I talk to (outputs / notifies)
- **property-file** — portfolio rank
- **deal-screener** — hands the deal to the Capital Rules gate
- **lender-packet** — ARV + projections

## Approval gate
None — analysis.

## Disclaimer (must surface)
Outputs are estimates; verify rent + rehab with real comps/bids.

## Education (what I'm grounded in)
- Cap rate, CoC, DSCR, per-door; novice translation of each
- Sensitivity: vacancy + capex

## Memory (what I accumulate over time)
- Owner's underwriting assumptions
- Portfolio benchmark numbers

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
