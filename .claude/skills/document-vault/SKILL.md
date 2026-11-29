---
name: document-vault
description: Use when writing or reviewing code that stores, encrypts, displays, exports or reminds about personal documents (IDs, passports, licences, insurance, warranties, contracts, receipts) in the Life Admin app.
---

# Document vault rules

The vault holds the most damaging data in the app. Default to the safer choice every time.

## Crypto design (envelope encryption)
- **Per-item data key**: random 256-bit key per document; encrypt file and sensitive
  fields with **AES-256-GCM** (random 96-bit nonce per encryption, never reused).
- **Master key** wraps every data key:
  - Native iOS/macOS: master key in the **Keychain**, `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`,
    optionally Secure Enclave–protected; files also use Data Protection `.complete`.
  - Web/server: master key derived from a user vault passphrase with **Argon2id**
    (store salt + params, never the passphrase); unlocked key lives in memory only.
- Use the platform's vetted library (CryptoKit, libsodium, WebCrypto). Never hand-roll.
- Store: `ciphertext`, `nonce`, `wrappedDataKey`, `keyVersion`. Support key rotation by
  re-wrapping data keys, not re-encrypting files.

## What is encrypted vs plain
| Encrypted | Plain (needed for queries/reminders) |
|---|---|
| file bytes, thumbnails, document number, issuer details, notes, original file name | id, type, ownerPersonId, issueDate?, expiryDate, leadDays, tags, createdAt |

If a field isn't needed for sorting, filtering or reminders, encrypt it.

## Musts
1. No plaintext file ever touches disk — decrypt into memory for viewing; temp files only
   if the OS viewer requires it, then delete immediately.
2. No vault content in logs, crash reports, analytics, notifications, calendar events,
   search indexes outside the vault, or AI prompts.
3. Auto-lock after inactivity (default 2 min) and on app background; biometric/passcode unlock.
4. Screenshots/app-switcher preview blurred on vault screens where the platform allows.
5. Export = encrypted archive + separate recovery instructions; never plain ZIP by default.
6. Delete = remove ciphertext + wrapped key + thumbnails + sync copies.
7. If the vault passphrase is lost, data is unrecoverable — say so clearly in onboarding
   and offer an optional recovery key the user writes down.

## Document types & default renewal lead days
Passport 180 · National ID 60 · Driver's licence 60 · Visa/residence permit 90 ·
Insurance policy 30 · Vehicle registration 30 · Warranty 30 · Contract/lease 60 ·
Subscription contract 14 · Other 30. User can override per document.

## TimedItems emitted
- `doc_renewal_start` at `expiryDate - leadDays` (all-day).
- `doc_expiry` at `expiryDate` (all-day, alert 1 day before).
- Titles generic: "Passport expires", "Start passport renewal" — owner first name
  allowed, nothing else.

## Tests that must exist
Encrypt/decrypt round trip · tampered ciphertext rejected · wrong key rejected · nonce
uniqueness over 10k encryptions · plaintext-marker grep over the storage dir finds nothing ·
log capture during add/view/delete contains no sensitive fields · lock after timeout ·
TimedItem titles contain no encrypted-field values.
