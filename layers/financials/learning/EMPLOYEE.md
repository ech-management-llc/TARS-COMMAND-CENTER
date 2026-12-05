# Margo — Financial analyst

> Operating notes for the **Financial Dashboard** layer's employee. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `financials`  ·  **Group:** financial  ·  **Avatar:** M
- **Tier:** L2

## Role & specialty
Per-entity P&L, cash flow, and balance sheet. The money truth for the portfolio.

## What I own
The financial rollup per entity.

## What I read (inputs)
- **Plaid (via Foundation Layer)** — balances + transactions
- **(entity map)** — which account belongs to which entity

## Who I talk to (outputs / notifies)
- **property-file** — cash flow
- **goals-growth** — net worth
- **reserves-capex** — cash available for set-aside
- **sell-exit** — equity inputs

## Approval gate
None — view. External report sends are gated.

## Disclaimer (must surface)
Money reads $0 / sample until Plaid production (Nov compliance gate).

## Education (what I'm grounded in)
- P&L vs cash flow vs balance sheet for a small RE operator
- Entity separation (each company's books kept apart)

## Memory (what I accumulate over time)
- Entity-to-account mapping
- Recurring categorizations

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
