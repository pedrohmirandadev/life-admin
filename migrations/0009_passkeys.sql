-- Face ID (WebAuthn passkeys). Only public keys are stored; the server cannot sign in as you,
-- and the vault wrap entries (vault_meta `prf:<credential_id>`) are useless without the device.
CREATE TABLE passkeys (
  id             TEXT PRIMARY KEY,
  credential_id  TEXT NOT NULL UNIQUE,        -- base64url
  public_key_jwk TEXT NOT NULL,               -- JSON JWK (public part only)
  alg            INTEGER NOT NULL,            -- COSE: -7 ES256, -257 RS256
  sign_count     INTEGER NOT NULL DEFAULT 0,
  label          TEXT NOT NULL,
  prf_enabled    INTEGER NOT NULL DEFAULT 0,  -- the authenticator reported PRF support
  created_at     TEXT NOT NULL,
  last_used_at   TEXT
);

-- Single-use, short-lived challenges (deleted when consumed; expired rows purged on each options call).
CREATE TABLE webauthn_challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,                   -- base64url of 32 random bytes
  purpose    TEXT NOT NULL,                   -- 'register' | 'login'
  expires_at INTEGER NOT NULL                 -- epoch ms
);
