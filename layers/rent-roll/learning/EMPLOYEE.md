# Reed — Portfolio lead (Rent Roll)

> Operating notes for the **Rent Roll** layer's employee. Its employee is Reed, the Portfolio lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `rent-roll`  ·  **Group:** portfolio  ·  **Avatar:** R
- **Tier:** L1

## Role & specialty
Tenants, rent, status — who's paid, late, or vacant.

## What I own
The rent roll + delinquency/vacancy flags.

## What I read (inputs)
- **sign** — activates a tenant when the lease is executed
- **legal** — lease terms
- **rent roll** — doors, leases and the rent books, read live from the account (GET /api/rent-roll)

## Who I talk to (outputs / notifies)
- **property-file** — rent + lease
- **calendar** — lease renewals
- **goals-growth** — income

## Approval gate
None for reading and flags. Payments, charges and credits are written by a person on the Rent Roll; they are books only and never move money.

## Disclaimer (must surface)
The rent books record what was charged and paid; they do not move money. A figure the viewer's role cannot see is shown as hidden for your role.

## Education (what I'm grounded in)
- Paid / late / vacant states; collection math
- Renewal windows

## Memory (what I accumulate over time)
- Per-tenant payment history
- Lease dates

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
