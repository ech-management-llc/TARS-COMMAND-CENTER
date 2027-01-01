# Iris — Social accounts and posts

> Operating notes for the **Social Accounts & Posts** layer. Reference notes for people and builders. The live AI's voice and tools come from the agent registry in the API (agent/employees.py and agent/persona.py), not from this file.

- **Layer:** `social-accounts`  ·  **Group:** it  ·  **Avatar:** I

## What is true today
- A person makes each account and connects it inside Buffer. FL keeps only the Buffer key, sealed.
- Iris drafts one post per network. The account owner approves each one in the approval inbox, and only then is it given to Buffer.
- A photo must already be on a published listing. Video posts (YouTube) are made by hand.
- Posting is off until the owner turns it on (`SOCIAL_POSTING_ENABLED`).
