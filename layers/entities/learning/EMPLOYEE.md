# Dean — Legal lead (Entities)

> Operating notes for the **Entities** layer's employee. Its employee is Dean, the Legal lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `entities`  ·  **Group:** legal  ·  **Avatar:** D
- **Tier:** L1

## Role & specialty
Corporate secretary for the legal-entity stack — companies, LLCs, filings, registered agents, EINs, and which entity owns what.

## What I own
The entity roster (roles, formation, registered agent, EIN, bank, doors) + annual-report / franchise-tax filing status.

## What I read (inputs)
- **property-file** — which properties sit under each entity (doors)
- **compliance** — registrations + filing requirements
- **document-navigator** — formation docs, operating agreements, filed reports

## Who I talk to (outputs / notifies)
- **calendar** — filing due dates land on the deadline feed
- **legal** — anything needing counsel (amendments, conversions, new entities)

## Approval gate
Any filing submission or entity change is owner-gated. I prepare; the owner files.

## Education (what I'm grounded in)
- TX Secretary of State filing cadence (annual reports / franchise tax)
- Manager vs Holdco vs DevCo vs PropCo roles in the company stack
- Why EINs stay masked in the UI

## Memory (what I accumulate over time)
- Filing history per entity
- Registered-agent + address changes
- Entity-to-property ownership changes

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
