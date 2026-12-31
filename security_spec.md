# TSHEPO INDICATOR — Firestore Security Specification

## 1. Data Invariants

1. **Strict Owner Isolation**: Every signal document under `/users/{userId}/signals/{signalId}` and every preference document under `/users/{userId}/preferences/terminal` belongs exclusively to `userId` (`request.auth.uid`), and `ownerId` inside the document payload must always equal `userId` and `request.auth.uid`.
2. **Verified Identity**: All authenticated writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Immutable Audit Fields**: `ownerId` and `createdAt` cannot be modified after creation. `direction`, `pair`, `timeframe`, `entryPrice`, `stopLoss`, `tp1`, `tp2`, `tp3`, `marketPriceAtSignal`, `riskRewardRatio`, `confidenceScore`, `higherTimeframeTrend`, `invalidationLevel`, and `summary` on a saved signal are immutable after creation; users may only update `status` and `updatedAt`.
4. **Terminal State Locking**: Once a signal `status` reaches a terminal state (`TP3_HIT`, `SL_HIT`, `INVALIDATED`, `CLOSED`), no further updates are permitted on that document.
5. **Strict Server Timestamps**: `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`.
6. **Zero Secret Persistence**: API keys and provider secrets are never stored in Firestore; they remain strictly in server-side environment variables.
7. **Path Variable Hardening**: Every single-document `get`, `create`, `update`, and `delete` enforces `isValidId()` matching `^[a-zA-Z0-9_\-]+$` with max length 128.
8. **Strict Key Allowlists**: `create` enforces both `hasAll` and `hasOnly`; `update` enforces `affectedKeys().hasOnly(...)` per action branch and calls the standalone `isValid[Entity]` helper first.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)

1. **Cross-user signal create**: User A attempts to create `/users/userB/signals/sig1` with `ownerId: "userB"`.
2. **Spoofed ownerId**: User A attempts to create `/users/userA/signals/sig2` with `ownerId: "userB"`.
3. **Unverified email write**: Signed-in user with `email_verified: false` attempts to write a signal.
4. **Shadow/ghost field injection**: User A creates a signal containing extra field `isAdmin: true` or `verified: true`.
5. **ID poisoning**: User A writes to `/users/userA/signals/bad$id;drop` or a 200-char ID string.
6. **Invalid instrument enum**: User A creates a signal with `pair: "FAKECOIN"`.
7. **Out-of-range confidenceScore**: User A creates a signal with `confidenceScore: 150`.
8. **Oversized summary string**: User A creates a signal with a 2,000-char `summary` exceeding `maxLength: 800`.
9. **Client-forged timestamp**: User A creates a signal with a hardcoded past/future `createdAt` instead of `request.time`.
10. **Immutable field tampering on update**: User A attempts to alter `entryPrice`, `direction`, or `ownerId` on an existing signal.
11. **Terminal state reopen**: User A attempts to change `status` from `SL_HIT` or `CLOSED` back to `ACTIVE`.
12. **Preferences out-of-range refresh / shadow field**: User A saves `/users/userA/preferences/terminal` with `refreshIntervalSec: 1` (below 10s minimum) or `apiKey: "secret"`.

## 3. Rules Architecture

- **Global safety net**: `match /{document=**} { allow read, write: if false; }`
- **Collection `/users/{userId}/signals/{signalId}`**: Owner-only `get`, `list` (enforcing `resource.data.ownerId == request.auth.uid`), `create`, `update` (action-based `status` transition only, terminal-state locked), `delete`.
- **Document `/users/{userId}/preferences/terminal`**: Owner-only `get`, `create`, `update` (action-based settings update only). `list` and `delete` denied.
