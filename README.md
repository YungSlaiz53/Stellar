# FarmFund — Bitcoin & Lightning Agricultural Circular Economic Ecosystem

FarmFund connects Nigerian **Farmers**, **Farm Workers**, **Project Supervisors**, **Individual & Organisation Sponsors**, and **Administrators** inside a transparent agricultural economy powered by hybrid **Bitcoin (on-chain + Lightning Network)** payments, bilingual English/Hausa literacy, direct produce commerce, and verified local merchants.

---

## 1. Preserved Core Workflows & Rules

- **Strict Role Separation**: Five distinct roles (`Worker`, `Farmer`, `Supervisor`, `Sponsor`, `Admin`).
- **Sponsor-to-Farmer Agreements**: Optional **0% Standard Support** or explicit **30% Produce / Funds Share** (both parties must accept).
- **Direct Worker Wages (0% Deduction)**: Workers receive 100% of agreed wages with `sponsorShareDeducted === 0`.
- **Anti-Absconding Acceptance Fee Bonds**: Refundable 5% commitment bonds (`₦1,000–₦25,000` equivalent in Bitcoin satoshis) protecting Farmers, Sponsors, and Workers.
- **Controlled Project Supervision**: Supervisors only inspect agreements after explicit invitation and acceptance.
- **Historical Archive**: Prior Stellar/USDC/Soroban records are preserved read-only for compliance auditing.

---

## 2. Hybrid Bitcoin & Lightning Wallet Architecture

Every authenticated role (`Worker`, `Farmer`, `Supervisor`, `Sponsor`) supports either:
1. **External Self-Custody Wallet (Recommended)**: Connect Lightning/WebLN or supply a personal Bech32/Base58 Bitcoin address (`bc1...` / `tb1...` / `1...` / `3...`). FarmFund never requests private keys or 12/24-word seed phrases.
2. **Opt-In Managed Wallet Provider**: Server-generated Bitcoin & Lightning wallet requiring explicit written consent, with instant self-custody withdrawal support (`Withdrawal Requested`).
3. **Administrator Read-Only Oversight**: Admins inspect network health, wallet compliance, and confirmed ledger hashes without initiating commercial transfers.

Bitcoin values store exact integer **satoshis (`amountSats`)** and lock live Naira reference quotes (`exchangeRate`, `amountNgnReference`) via backend routes.

---

## 3. Circular Ecosystem Modules

- **FarmFund Bitcoin Academy (`/api/academy/*`)**: Free public bilingual (English + Hausa) curriculum across 14 lessons with interactive demos, quizzes, learner progress tracking, and Admin CMS.
- **Agricultural Produce Marketplace (`/api/marketplace/*`)**: Verified Farmers list harvest produce with NGN + BTC satoshi pricing, buyers pay via BIP21/Lightning QR, and orders track collection/delivery.
- **Bitcoin Merchant Network (`/api/merchants/*`)**: 8 local agricultural merchant categories with Admin verification badges, issue reporting, and QR checkout.
- **Community Impact Dashboard (`/api/impact/*`)**: Counts only verified, non-testnet real-world adoption events with CSV reporting.

---

## 4. Environment Configuration

Copy `.env.example` to `.env` and configure:

| Variable | Description | Default |
| --- | --- | --- |
| `BITCOIN_NETWORK` | Active Bitcoin network (`testnet`, `signet`, or `mainnet`) | `testnet` |
| `BITCOIN_ESPLORA_URL` | Blockstream / Mempool Esplora verification API | `https://blockstream.info/testnet/api` |
| `LIGHTNING_ENABLED` | Enable Lightning invoice/BIP21 generation | `true` |
| `BITCOIN_VAULT_SECRET` | Server-only AES-256-GCM vault encryption key | Server secret |
| `AUTH_SESSION_SECRET` | Server-only HMAC bearer session token key | Server secret |
| `NGN_ONRAMP_ENABLED` | Enable regulated NGN <-> BTC settlement partner | `false` |
| `FARMFUND_DEV_INITIAL_PASSWORD` | Server-only temporary password for dev codes (`Farm Add`, `WORK01`, `FAMER01`, `SUPV01`, `SPON01`, `COMP01`) | Server secret |

