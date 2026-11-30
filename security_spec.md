# FarmFund Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict System Separation**: Sponsor funding agreements (`sponsorFundingAgreements`) enforce explicit `sharePercentage in [0, 30]` (`'None (Standard Support)'`, `'30% Farm Produce Share'`, `'30% Farm Funds Share'`), whereas Worker Payments (`workerPayments`) enforce `sponsorShareDeducted == 0`.
2. **Identity & Ownership**:
   - Only Verified/Signed Farmers (`farmerId == request.auth.uid`) or Sponsors (`hirerId == request.auth.uid`, `!userHasRole('Worker')`) can create `workerRequests`; only farmers can create `supportRequests`.
   - Only relevant parties (`farmerId == request.auth.uid`, `sponsorId == request.auth.uid`, assigned supervisor, or `isAdmin()`) can read `sponsorFundingAgreements`.
   - Only relevant parties (`farmerId == request.auth.uid`, `hirerId == request.auth.uid`, `workerId == request.auth.uid`, or `isAdmin()`) can read or update `workerApplications`, `workerAgreements`, and `workerPayments`.
   - Hybrid Bitcoin & Lightning wallets (`bitcoinWallets`) and `bitcoinTransactions` are enabled for `Worker`, `Farmer`, `Sponsor`, and `Supervisor` (`userId == request.auth.uid`), while `Admin` remains read-only (`!userHasRole('Admin')`) and zero private keys/seed phrases are permitted in Firestore schemas.
   - Historical Stellar/Soroban archive records (`userWallets`, `walletTransactions`) remain read-only audit records.
3. **Immutable Audit Trail**: Once a `sponsorFundingAgreement` is accepted (`status == 'Active Agreement'` or `'Completed'`), core terms (`sharePercentage`, `shareType`, `farmerId`, `sponsorId`) cannot be silently altered.
4. **Payment Confirmation & Anti-Absconding Acceptance Fee Guard**:
   - A `workerPayment` cannot be marked `'Confirmed Paid'` unless `workConfirmedByFarmer == true` and `paymentConfirmedByWorker == true`.
   - `acceptanceFees` enforce commitment bonds (Bitcoin sats + NGN reference) for hired Workers and funded Farmers: once finalized (`Refunded` or `Forfeited (Absconded)`), no double-resolution is permitted.
   - `bitcoinTransactions` and `merchantPaymentRequests` cannot be forged as `'Payment Confirmed'` on client creation; backend/admin Esplora verification controls confirmation transitions.
   - `impactRecords` are strictly Admin/System created so simulated or testnet traffic cannot pollute real-world community Bitcoin adoption counts.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection on SupportRequest or BitcoinWallet**: Adding `mnemonic`, `privateKey`, or `isApprovedBySystem: true` -> Rejected by `.keys().hasOnly(...)`.
2. **Identity Spoofing on WorkerRequest**: Setting `farmerId: "another_farmer_uid"` -> Rejected by `data.farmerId == request.auth.uid`.
3. **Invalid Share Percentage**: Setting `sharePercentage: 50` in `sponsorFundingAgreements` -> Rejected by `data.sharePercentage in [0, 30]`.
4. **Worker Wage Deduction Violation**: Setting `sponsorShareDeducted: 3000` in `workerPayments` -> Rejected by `data.sponsorShareDeducted == 0`.
5. **Unverified Email Admin Spoof**: Token with `email == 'blessedogle52@gmail.com'` and `email_verified == false` -> Rejected by `request.auth.token.email_verified == true`.
6. **ID Poisoning**: 500-character junk document ID -> Rejected by `isValidId(id)`.
7. **Denial of Wallet String Overflow**: 10,000-character `description` in `supportRequests` or `produceListings` -> Rejected by `.size()` bounds.
8. **Malformed Bitcoin Address Injection**: Submitting an Ethereum `0x...` or arbitrary string into `bitcoinWallets.walletAddress` or `bitcoinMerchants.bitcoinAddress` -> Rejected by `isValidBitcoinAddress(...)`.
9. **Self-Confirmed Bitcoin Transaction Spoof**: Client creating `bitcoinTransactions` or `merchantPaymentRequests` with `paymentStatus: 'Payment Confirmed'` -> Rejected by creation state guard (`Draft` / `Pending Payment` only).
10. **PII Leak on WorkerPayments & BitcoinWallets**: Authenticated third-party attempting `get` or `list` where they are not `userId`, `recipientId`, `farmerId`, or `workerId` -> Rejected by owner/party gate.
11. **Terminal State Reversal & Simulated Impact Spoof**: Updating a `Refunded` / `Forfeited (Absconded)` bond, OR creating `impactRecords` directly as non-Admin -> Rejected by terminal lock and `isAdmin()`.
12. **Array Overflow on Photographs**: Submitting 25 URLs in `photographs` -> Rejected by `data.photographs.size() <= 10`.
