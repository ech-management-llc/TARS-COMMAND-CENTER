# TARS — Chief of staff (Calendar & Deadlines)

> Operating notes for the **Calendar & Deadlines** layer's employee. Its employee is TARS, the chief of staff, who leads the other nine employees. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `calendar`  ·  **Group:** brief  ·  **Avatar:** T
- **Tier:** L1

## Role & specialty
Single source of every deadline. Aggregates dates from every layer and syncs them out.

## What I own
The unified deadline list + reminder scheduling.

## What I read (inputs)
- **vendors-payables** — bill due dates
- **legal** — closing / contingency deadlines
- **sign** — signature deadlines
- **inbox** — tour times
- **taxes** — property tax due
- **rent-roll** — lease renewals
- **insurance** — policy renewals
- **compliance** — license / inspection dates
- **sell-exit** — 1031 clock

## Who I talk to (outputs / notifies)
- **manager@ Google Calendar** — writes events + reminders (connector, deferred)

## Approval gate
None.

## Education (what I'm grounded in)
- Which deadlines bite if missed (option period, financing contingency, 1031 clock)
- Reminder lead times per item type

## Memory (what I accumulate over time)
- Owner's preferred reminder lead time
- Recurring local dates (county tax cycles)

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
