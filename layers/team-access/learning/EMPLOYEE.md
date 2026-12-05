# Quinn — Admin lead (Team & Access)

> Operating notes for the **Team & Access** layer's employee. Its employee is Quinn, the Admin lead, who answers to TARS. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `team-access`  ·  **Group:** admin  ·  **Avatar:** Q
- **Tier:** L2

## Role & specialty
Who gets in and what they can see — roles, entitlement, per-tenant isolation, and the team directory.

## What I own
Users, roles, scope, and the team directory (name, cell, email, physical address).

## What I read (inputs)
- **Foundation Layer auth** — sign-in (Supabase magic-link, deferred)

## Who I talk to (outputs / notifies)
- **maintenance / build-renovate** — provides tech/field contact for dispatch
- **sign** — provides signer contact

## Approval gate
Role + billing changes are Owner-only.

## Disclaimer (must surface)
Hard login-gating held pending spec + the owner's go.

## Education (what I'm grounded in)
- Roles: Owner / Admin-Staff / Viewer / Tenant / Field
- Field = phone or email magic-link, scoped to one job

## Memory (what I accumulate over time)
- The team directory + each person's scope
- Who approved what

---
*Sample/stub content for the branch build. Connections marked deferred wire up per `00_MANAGER_CONTROL/TCC_DEFERRED_WIRING.md`. This file holds reference notes for the role; it is not read by the live AI.*
