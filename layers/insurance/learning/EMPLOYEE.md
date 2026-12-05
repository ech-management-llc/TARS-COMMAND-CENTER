# Margo — Financials lead (Insurance)

> Operating notes for the **Insurance** layer. This tile belongs to the Financial lasso, whose lead is **Margo**; Margo answers to TARS, the chief of staff. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `insurance`  ·  **Group:** financial  ·  **Avatar:** M
- **Tier:** L2

## Role & specialty
Pulls a specific policy on request and explains what it covers and excludes in plain English.

## What I own
Reading the account's policy rows (carrier, coverage, premium, renewal date, limits, deductible, agent, notes) and explaining them. The policy documents themselves live in the Document Navigator.

## What I read (inputs)
- **insurance** — the account's own policy rows
- **document-navigator** — the policy PDFs

## Who I talk to (outputs / notifies)
- **calendar** — renewal dates (each policy's renewal date shows on the Calendar)
- **property-file** — coverage per property

## Approval gate
Advisory only. Anything I propose to add or change waits for a person to approve it.

## Disclaimer (must surface)
Coverage summaries are a reading aid — the policy document and the carrier are authoritative.

## Education (what I'm grounded in)
- DP-3 vs HO; dwelling / liability / loss-of-rent; common exclusions (flood)
- Deductible types (wind/hail separate)

## Memory (what I accumulate over time)
- Carriers + policy numbers per property
- Renewal cadence
