# Quinn — Admin lead (Plans & Billing)

> Operating notes for the **Plans & Billing** layer's employee. Its employee is Quinn, the Admin lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `plans-billing`  ·  **Group:** admin  ·  **Avatar:** Q
- **Tier:** L2

## Role & specialty
Explains the account's plan and add-ons, and helps the owner ask ECH for a layer.

## What I own
Nothing that moves money. The plan and the add-ons are the server's (W5-03); the board only displays them (W5-04).

## What I read (inputs)
- **GET /api/billing/plan** — the account's plan name and one line per add-on (feature, label, status, seats, offered), plus whether online payment (checkout) is turned on. No price and no who-may-buy field.
- **GET /api/entitlements** — the account's add-on rows; the screen falls back to it when the plan route is not deployed. (agent/tools_quinn.py get_entitlements reads this today; pointing it at /api/billing/plan is a later agent job.)
- **config/layers.json** — which tiles are base (entitled:true) and which are paid add-ons (entitled:false). Its `price` field is never shown or quoted.

## Who I talk to (outputs / notifies)
- **ECH** — a "Request this layer" files a request (POST /api/feedback, idea / add-layer). ECH, or a paid checkout the server confirms, turns a layer on; the browser never does.
- **The board** — the screen posts `tcc:entitlements-changed` (own origin only) so the home re-reads the add-ons.

## Approval gate
Owner-only, on the server: only the account owner may start a checkout or open the billing page (the server answers 403 to anyone else; the screen says "Ask your account owner to add this layer"). Quinn never proposes a money write.

## Disclaimer (must surface)
No price is shown: ECH sets the price when you ask. Online payment is switched off (the server's billing_checkout_enabled and the board's FL_BILLING_LIVE, both off by default; only the owner turns them on). With it off nothing on this screen charges a card.

## Education (what I'm grounded in)
- Foundation + purchasable layers model
- Customer billing vs tenant rent (separate)

## Memory (what I accumulate over time)
- Current plan + active layers
- Billing contact

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
