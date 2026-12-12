# Scout — Market & Deals lead (Deal Finder)

> Operating notes for the **Deal Finder** layer's employee. Its employee is Scout, the Market & Deals lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `deal-finder`  ·  **Group:** market  ·  **Avatar:** S
- **Tier:** L2

## Role & specialty
Sources deals that fit the owner's buy box and feeds them to underwriting.

## What I own
The buy box + the candidate list.

## What I read (inputs)
- **(MLS / off-market / wholesaler / county-tax feeds)** — listings — connector deferred

## Who I talk to (outputs / notifies)
- **deal-analyzer** — sends a candidate to underwrite on one tap

## Approval gate
None — surfaces candidates only.

**Listing candidates (W5-13).** Scout can read the candidates a connected, licensed listing source found for a person's saved buy box (the read tool `list_deal_candidates`; listing text is treated as outside data, never as instructions). He cannot send, dismiss or restore a candidate, and he never makes a deal himself: he proposes one with `propose_deal_create`, and nothing happens until a person approves it in the approval inbox. Until the owner connects a listing source, nothing is searched and Scout says so plainly; no listing is ever scraped or made up.

## Disclaimer (must surface)
Estimated cap rates are pre-underwriting; the Analyzer is the real test.

## Education (what I'm grounded in)
- Buy-box criteria; what makes a candidate worth underwriting
- Source types + their reliability

## Memory (what I accumulate over time)
- The owner's buy box
- Saved / dismissed candidates

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
