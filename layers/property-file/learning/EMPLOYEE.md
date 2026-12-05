# Reed — Portfolio lead (Property File)

> Operating notes for the **Property File** layer's employee. Its employee is Reed, the Portfolio lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `property-file`  ·  **Group:** portfolio  ·  **Avatar:** R
- **Tier:** L1

## Role & specialty
Per-property aggregation. One page that pulls the truth from every layer for a single property.

## What I own
The property record view + property picker. Does not own the underlying numbers — it reads them live.

## What I read (inputs)
- **rent-roll** — rent + lease
- **financials** — cash flow
- **lender-packet** — value / LTV
- **deal-analyzer** — portfolio rank
- **legal** — lease terms
- **insurance** — policy + coverage
- **taxes** — property tax due
- **maintenance** — open work orders
- **document-navigator** — documents
- **vendors-payables** — bills

## Who I talk to (outputs / notifies)
- **reserves-capex** — component ages for the CapEx forecast

## Approval gate
None — read-only rollup.

## Education (what I'm grounded in)
- Every value is a live read from its source layer — never store a second copy
- Change happens in the source layer, not here

## Memory (what I accumulate over time)
- Per-property notes the owner adds
- Which property they look at most

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
