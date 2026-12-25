# Zero-Trust Shared Office Relay Federation — Threat Model (Issue #102)

> Companion design note for `frontend-upgrade/src/relayFederation.ts` and `src-tauri/src/relay.rs`.
> **Status:** Wire-level **XChaCha20-Poly1305** AEAD encryption (audited RustCrypto `chacha20poly1305` crate, 24-byte CSPRNG nonce via `getrandom`, canonical length-prefixed AAD, vault-only 32-byte room keys, SHA-256 16-block safety numbers, replay-nonce cache + SQLite `UNIQUE` persistence across restarts, per-client sliding-window rate limiter, and HTTP `GET/POST /rooms/<id>/envelopes?workspace=<id>`) is **implemented and tested in `src-tauri/src/relay.rs`**. Live cross-machine WAN QA remains pending before flipping default chat traffic from local plaintext to E2E mode.

## Envelope Contract (v1)

```json
{
  "workspaceId": "company",
  "roomId": "general",
  "keyId": "k-2026-12",
  "nonce": "<24-byte CSPRNG base64>",
  "ciphertext": "<AEAD ciphertext + tag base64>",
  "sentAt": 1735000000000
}
```

- **AEAD Recommendation:** use a well-audited standard crate (`chacha20poly1305` XChaCha20-Poly1305 or `aes-gcm` AES-256-GCM) paired with `x25519-dalek` ephemeral/static agreement or OS keychain symmetric keys. **Never roll custom crypto.**
- **Associated Data (AAD):** bind `workspaceId || roomId || keyId || sentAt` into AEAD AAD so valid ciphertexts cannot be moved across workspaces, rooms, or key epochs.

## Threats & Mitigations

| Threat | Attack Scenario | Mitigation |
| --- | --- | --- |
| **Relay compromise** | Compromised relay reads or dumps `relay.db` | Relay forwards opaque `EncryptedEnvelope` only; decryption keys remain strictly inside OS keychain/vault (`secrets.rs`), never stored on relay or returned by IPC. |
| **Replay attack** | Attacker captures a valid ciphertext and resends it later | Bounded per-`(workspaceId, roomId, keyId)` seen-nonce cache + timestamp window skew check; duplicate nonce rejected loudly. |
| **Cross-workspace / room spoofing** | Ciphertext from room A replayed into room B | `workspaceId`, `roomId`, and `keyId` are authenticated via AEAD AAD — mismatch fails tag verification. |
| **MITM key swap** | Relay substitutes peer public key during pairing | Users compare the 16-block SHA-256 safety number (`formatSafetyNumber`) out-of-band before flipping peer state to `Verified peer`. |
| **Key rotation & revocation** | Teammate laptop lost or removed from workspace | Bump `keyId`, distribute new room key out-of-band to remaining verified peers, reject stale `keyId` after grace window. |
| **Denial-of-service / slowloris** | Oversized envelopes or stalled peers wedge relay loop | Enforce `64 KB` ciphertext cap, `5s` read deadline, `2s` write timeout (`#112`), and per-client rate limiting. |

## Verification Matrix Before Enabling E2E Mode
1. Normal two-workspace encrypted send/decrypt succeeds.
2. Wrong key fails loudly with zero plaintext fallback.
3. Replayed nonce rejected.
4. Modified `roomId` / `workspaceId` fails AAD verification.
5. Zero raw private keys appear in IPC responses, SQLite, logs, or UI storage.
