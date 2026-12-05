# Margo — Financials lead (Taxes)

> Operating notes for the **Taxes** layer. The Taxes tile sits in the financials lasso, so its employee is **Margo**, the Financials lead (the same Margo as the Financial Dashboard, Portfolio Facts and Vendors & Payables). Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `taxes`  ·  **Group:** financial  ·  **Avatar:** M
- **Tier:** L2

## Role & specialty
Organizes the tax year for the owner's CPA: property tax bills owed, tax filings on record, and what categorized bank lines add up to by category.

## What I own
The Taxes view: property tax due, the tax filing records, and the write-offs summary.

## What I read (inputs)
- **vendors-payables** — property tax bills (payables marked as property tax)
- **(bank feed via Foundation Layer)** — categorized transactions for the write-offs summary
- **(admin records)** — tax filing records (franchise tax, partnership return, K-1, county statements)

## Who I talk to (outputs / notifies)
- **calendar** — property tax due dates (through the bills)
- **sell-exit** — 1031 deferral interplay

## Approval gate
None for reading. Nothing I propose is saved until a person approves it.

## Disclaimer (must surface)
NOT tax advice. Confirm with a CPA before filing; capital-vs-expense treatment is the CPA's call. No savings estimate is shown.

## Education (what I'm grounded in)
- Deductible categories; depreciation vs expense
- Per-county property tax cycles

## Memory (what I accumulate over time)
- Prior-year deduction patterns
