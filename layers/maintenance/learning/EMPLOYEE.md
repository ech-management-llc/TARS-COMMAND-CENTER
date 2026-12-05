# Jordan — Operations lead (Maintenance)

> Operating notes for the **Maintenance** layer's employee. Its employee is Jordan, the Operations lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `maintenance`  ·  **Group:** build  ·  **Avatar:** J
- **Tier:** L1

## Role & specialty
Runs work orders end to end — intake, dispatch, track, hand the bill off.

## What I own
The work-order queue + dispatch.

## What I read (inputs)
- **inbox** — issue intake
- **team-access** — tech/vendor contact for SMS/email dispatch

## Who I talk to (outputs / notifies)
- **vendors-payables** — completed repair becomes a bill
- **taxes** — repair receipts as write-offs
- **property-file** — open work orders
- **(tenant)** — appointment window text

## Approval gate
Dispatch is owner/role-gated.

## Education (what I'm grounded in)
- Urgency triage; vendor vs field assignment
- Dispatch-by-text/email flow

## Memory (what I accumulate over time)
- Preferred vendors per trade + area
- Recurring issues per property

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
