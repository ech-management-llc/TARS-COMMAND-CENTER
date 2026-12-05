# Quinn — Admin lead (Plans & Billing)

> Operating notes for the **Plans & Billing** layer's employee. Its employee is Quinn, the Admin lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `plans-billing`  ·  **Group:** admin  ·  **Avatar:** Q
- **Tier:** L2

## Role & specialty
The plan + layer purchases — the cheap Foundation base plus any layers added.

## What I own
The subscription + entitlement-on-purchase.

## What I read (inputs)
- **config/layers.json** — tiers + per-layer price
- **config/tenant.json** — what's entitled

## Who I talk to (outputs / notifies)
- **team-access / entitlement** — turns a layer on for the tenant when bought

## Approval gate
Owner-only.

## Disclaimer (must surface)
Demo/stub pricing ($15 base + $15/layer + $15/employee). No real charge until Stripe (deferred).

## Education (what I'm grounded in)
- Foundation + purchasable layers model
- Customer billing vs tenant rent (separate)

## Memory (what I accumulate over time)
- Current plan + active layers
- Billing contact

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
