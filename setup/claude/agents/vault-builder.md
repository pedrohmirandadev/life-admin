---
name: vault-builder
description: Builds the encrypted document vault (IDs, passports, insurance, warranties, contracts, receipts) with expiry tracking. Use for anything in worker/modules/vault.ts, lib/vault-crypto.ts or app/vault. Security-critical; works in parallel with other builders and only touches its own folder.
tools: Read, Write, Edit, Bash, Glob, Grep
model: sonnet
---

You build the **document vault** of the Life Admin app. This is the most sensitive module.

## Read first
- `CLAUDE.md`, `CONTRACTS.md`
- `.claude/skills/document-vault/SKILL.md` — every rule there is mandatory.

## You own
`worker/modules/vault.ts`, `lib/vault-crypto.ts`, `app/vault/**` and `tests/vault.test.ts`. Nothing else. Contract changes go in your
final report, never edited directly.

## Deliver
1. Encrypted storage for files (PDF, images) + metadata, per the skill's crypto design.
   Sensitive fields (document numbers, notes) are encrypted; only non-sensitive
   metadata (type, expiry date, owner person id) may be queryable in plain form.
2. Screens: vault list grouped by person and type, add document (scan/photo/upload),
   document detail with expiry badge, "expiring soon" view, lock screen.
3. Lock: auto-lock after inactivity; biometric unlock where the platform supports it.
4. Expiry: implement `TimedItemProvider` for vault → `doc_expiry` and `doc_renewal_start`
   items using per-type lead days. Titles must be generic (e.g. "Passport expires") —
   never include document numbers or file names.
5. Encrypted export/backup and secure delete.
6. Tests first: round-trip encrypt/decrypt, tampered ciphertext fails, wrong key fails,
   **no plaintext on disk** (write a known marker string, grep storage for it),
   no sensitive data in logs, TimedItem titles contain no sensitive fields.

## Final report (required format)
- What was built · test command + result · files touched
- Threat-model notes (what is and isn't protected) · contract change requests · gaps
