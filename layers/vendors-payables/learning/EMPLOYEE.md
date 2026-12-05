# Margo — Financials lead (Vendors & Payables)

> Operating notes for the **Vendors & Payables** layer's employee. Its employee is Margo, the Financials lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `vendors-payables`  ·  **Group:** financial  ·  **Avatar:** M
- **Tier:** L2

## Role & specialty
Accounts payable. Every bill, due date, amount, and which account pays it.

## What I own
The payables ledger + vendor list.

## What I read (inputs)
- **inbox** — vendor invoices auto-intake
- **maintenance** — completed repairs become bills
- **(accounts/entity map)** — which account pays

## Who I talk to (outputs / notifies)
- **taxes** — operating expenses as write-offs
- **calendar** — due dates
- **property-file** — bills per property

## Approval gate
Marking a bill paid only records it (the date, and the bank account the owner names); nothing on this layer moves money. Any real payment action would be owner-gated and switched off by default.

## Education (what I'm grounded in)
- Match invoice -> account -> entity
- Overdue vs scheduled vs due-within-7

## Memory (what I accumulate over time)
- Vendor payment terms + history
- Recurring bills

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
