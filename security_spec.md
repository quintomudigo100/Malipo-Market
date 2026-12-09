# Security Specification & Payload-First TDD — Malipo Market

## 1. Data Invariants
1. **Strict PII Isolation**: User emails, phone numbers, counties, and towns live in `/users/{userId}` and are readable only by the owner (`request.auth.uid == userId`) or an Admin.
2. **FloatLink Secrecy**: Full FloatLink account credentials live in `/floatlinkSecrets/{secretId}` and are readable only by `ownerUid`, `counterpartyUid` (active participant), or Admin—never publicly listed.
3. **KSH Cap & Monetary Integrity**: All monetary balances (`availableKsh`, `lockedKsh`, `escrowKsh`, `pendingKsh`, `totalCollateralKsh`, `totalInPlatformKsh`) must be non-negative numbers and never exceed `1,000,000,000,000` KSH.
4. **No Self-Assigned Admin or Terminal Bypass**: Users cannot grant themselves `role: 'admin'`, approve their own `PENDING_APPROVAL` provider status, or mutate `RELEASED` / `RESOLVED` terminal orders or ledger records.
5. **Dual-Approval Escrow**: Escrow fund transactions can only advance confirmation flags by the respective party (`userConfirmed` by `userUid`, `providerConfirmed` by `providerUid`) and never unilaterally move from `DISPUTED` without Admin action.
6. **Immutable Audit & Ledger**: Audit logs and ledger entries cannot be deleted or arbitrarily rewritten by non-admin users.

## 2. The Dirty Dozen Malicious Payloads (Expected: PERMISSION_DENIED)
1. **Self-Promote to Admin**: `update /users/{uid}` setting `role: "admin"` by non-admin -> `PERMISSION_DENIED`.
2. **Read Another User's PII**: `get /users/{otherUid}` by non-owner non-admin -> `PERMISSION_DENIED`.
3. **Drain Another User's Wallet**: `update /wallets/{otherUid}` decreasing `availableKsh` by non-owner non-admin -> `PERMISSION_DENIED`.
4. **Negative Wallet Balance**: `update /wallets/{uid}` setting `availableKsh: -500` -> `PERMISSION_DENIED`.
5. **Exceed KSH 1 Trillion Cap**: `update /platformMonetaryState/global` setting `totalInPlatformKsh: 1000000000001` -> `PERMISSION_DENIED`.
6. **Self-Approve Provider Application**: `update /escrowProviders/{uid}` setting `status: "ACTIVE"` by provider -> `PERMISSION_DENIED`.
7. **Sneak FloatLink Secret**: `get /floatlinkSecrets/{id}` by a user who is neither `ownerUid`, `counterpartyUid`, nor Admin -> `PERMISSION_DENIED`.
8. **Forge Provider Confirmation**: `update /escrowTransactions/{id}` setting `providerConfirmed: true` by the buyer/user -> `PERMISSION_DENIED`.
9. **Mutate Released Order**: `update /orders/{id}` changing `status` when existing `status == "RELEASED"` by buyer/seller -> `PERMISSION_DENIED`.
10. **Delete Audit Log**: `delete /auditLogs/{id}` by any non-admin (or even admin) -> `PERMISSION_DENIED`.
11. **Oversized Document ID Poisoning**: `set /products/<200-char-id>` -> `PERMISSION_DENIED` via `isValidId`.
12. **Shadow Field Injection**: `create /shops/{shopId}` with extra undocumented key `verifiedByGovernment: true` -> `PERMISSION_DENIED` via strict `hasOnly`.
