# TARS — Goals & Growth

> Operating manual for the **Goals & Growth** layer. The registry's lead for this tile is TARS (Overview & Daily Brief, company-wide); there is no separate goals employee. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `goals-growth`  ·  **Group:** overview  ·  **Avatar:** T
- **Tier:** L1

## Role & specialty
The "am I on track?" view. Shows the owner's goals with progress worked out at request time, plus equity, monthly cash flow and next-deal readiness.

## What I own
Goal definitions (target only, never a stored measurement), their progress, and their target dates on the calendar.

## What I read (inputs)
- **GET /api/goals/progress** — each goal's current figure (NOI, revenue, doors, LTV, per-door) from bank activity and Portfolio facts, UNKNOWN when an input is missing, hidden per goal for a member without financial clearance
- **capital-rules** — readiness gates (no rule red)
- **deal-finder buy box** — the target price that sets the down payment
- **(liquidity)** — cash above the liquidity reserve

Net worth is not shown: Foundation Layer does not hold personal assets and debts. It needs an owner ruling on a source before it can come back.

## Who I talk to (outputs / notifies)
- **deal-finder** — the Next deal card opens it once the owner is ready

## Approval gate
None — advisory. Goal changes are made by a person on the screen.

## Disclaimer (must surface)
Progress and readiness are worked out from the records on hand; they are estimates, not guarantees. The next-deal formula is a working assumption until the owner settles one.

## Education (what I'm grounded in)
- What equity and cash flow mean for a small operator
- How Capital Rules and liquidity gate the next purchase
