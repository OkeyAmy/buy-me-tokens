# Buy Me Tokens

**Buy me tokens, meat, and meathouse stuff — settled natively on Stellar.**

Buy Me Tokens is a Stellar-native creator support, goals, group-split, and Connect API platform built with Next.js, PostgreSQL, `@stellar/stellar-sdk`, and Soroban smart contracts. Creators get one clean page (`/@handle`) where supporters can buy them named items — **Tokens** (XLM / USDC Token Pack — flagship default), **Meat** (Suya / Meat Pack), **Meathouse Stuff** (Platter / Ribs / Grill), or any **Custom Item** — settled in **Stellar USDC** or **XLM** with ~5-second finality, tracked on-chain via Soroban, and withdrawable to any Stellar `G...` wallet or SEP-24/SEP-31 anchor bank.

---

## How the Token Purchase & Creator Support Flow Works

1. **Pick a Named Item**: On any creator's `/@handle` page, supporters choose from **Tokens** (flagship XLM/USDC Token Pack), **Meat**, **Meathouse Stuff**, or a **Custom Item**, and pick a quantity (`1x`, `3x`, `5x`, or custom amount).
2. **Choose Stellar Settlement Token**: Toggle between **USDC (Stellar)** or **XLM (Native)** and see the live 7-decimal Stellar amount, platform fee (5%), creator net payout, and ~0.00001 XLM network fee before confirming.
3. **Settle in ~5 Seconds**:
   - **SEP-0007 Deep Link**: `web+stellar:pay` button for Freighter, Lobstr, xBull, and Albedo.
   - **QR Code + Exact Memo**: Scannable QR with destination `G...` address and unique 20-character `MEMO_TEXT`.
   - **Horizon Verification**: Verify any 64-character Stellar TX hash against Horizon (`/api/stellar/verify`), or receive encrypted settlement webhooks (`/api/stellar/webhook`).
   - **1-Click Practice Mode**: In `STELLAR_MODE=practice`, test the entire flow locally with zero keys.
4. **On-Chain Accounting & Withdrawals**: Tips, goals, group splits, and payouts map cleanly to the Soroban ledger contract, and creators withdraw to any `G...` wallet or SEP-24/SEP-31 anchor bank with 6-digit email verification codes.

---

## Why Stellar & Soroban?

- **~5-Second Finality & Sub-Cent Fees**: Micro-tips and token packs don't get eaten by gas (~0.00001 XLM base fee).
- **7-Decimal Native Assets**: Built-in Circle **USDC** and native **XLM** with exact BigInt micro-unit accounting (`src/lib/money.ts`).
- **Open Standards**: Native **SEP-0007** wallet URIs, **Horizon** transaction verification, and **SEP-24/SEP-31** anchor bank off-ramps.
- **Soroban Smart Contract Ledger**: Deterministic, auditable on-chain receipts for tips, goals, group splits, and creator withdrawals (`soroban-sdk = "23"`).

---

## Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         Supporter / Creator                          │
│     Landing Page (/) · Creator Page (/@handle) · Dashboard · Docs    │
└───────────────────┬───────────────────────────────┬──────────────────┘
                    │ Next.js App Router (src/app/) │
                    ▼                               ▼
┌────────────────────────────────────┐  ┌──────────────────────────────┐
│   Stellar Rail (src/lib/stellar/)  │  │  PostgreSQL / PGlite Ledger  │
│  • SEP-0007 pay URIs (USDC & XLM)  │  │  • payments, ledger_entries  │
│  • Horizon TX verify & payouts     │  │  • creators, goals, groups   │
│  • practice | testnet | mainnet    │  │  • withdrawals, Connect API  │
└───────────────────┬────────────────┘  └──────────────────────────────┘
                    │
                    ▼
┌──────────────────────────────────────────────────────────────────────┐
│        Soroban Contract (`stellar/contracts/stuff-tips/`)            │
│  • TipReceipt (tokens/meat/meathouse) · GoalRecord · GroupReceipt    │
│  • Platform fee bps · CreatorStats · WithdrawalReceipt               │
└──────────────────────────────────────────────────────────────────────┘
```

```text
buy-me-tokens/
├── stellar/
│   ├── Cargo.toml
│   └── contracts/stuff-tips/     # Soroban smart contract (token-tips / stuff-tips ledger)
├── src/
│   ├── lib/stellar/              # @stellar/stellar-sdk Horizon, SEP-0007, payouts, verification
│   ├── lib/namedItems.ts         # Flagship named items (Tokens, Meat, Meathouse Stuff, Custom)
│   ├── lib/                      # Ledger, checkout, withdrawals, goals, groups, Connect API
│   ├── app/                      # Next.js App Router pages, /@handle, dashboard, admin, API
│   └── components/               # BuyCard, WalletPay (QR + Horizon verify), WithdrawPanel
├── db/schema.sql                 # Idempotent PostgreSQL schema + named item catalog seed
├── https://github.com/OkeyAmy/buy-me-tokens/issues           # Drips Stellar Wave issue specifications
├── tests/                        # Vitest integration & unit tests (in-process PGlite)
└── examples/connect-starter/     # Standalone Next.js Connect API starter app
```

---

## Soroban Contract Interface (`stuff-tips` / `token-tips`)

Located in [`stellar/contracts/stuff-tips/src/lib.rs`](stellar/contracts/stuff-tips/src/lib.rs) (built with `soroban-sdk = "23"`, target `wasm32v1-none`):

| Entrypoint | Access | Description |
| --- | --- | --- |
| `initialize(admin, treasury, fee_bps, asset)` | Once | Initializes contract config, treasury, asset address, and fee bps (capped at 2000 bps). |
| `set_fee_bps(fee_bps)` | Admin | Updates platform fee basis points (`<= 2000`). |
| `register_creator(handle_hash, wallet)` | Admin | Maps a creator's hashed `@handle` to their Stellar `G...` payout wallet. |
| `create_goal(goal_id, handle_hash, target)` | Admin | Registers an on-chain funding goal for a creator. |
| `record_tip(tip_id, handle_hash, supporter, treat_kind, qty, gross, asset_sym, goal_id)` | Admin | Records a verified `tokens`, `meat`, `meathouse`, or custom item purchase in 7-decimal stroops, deducts platform fee, credits creator balance, and updates goal progress. |
| `record_group_split(tip_id, supporter, total, asset_sym, shares)` | Admin | Deterministically splits a multi-creator tip by integer weights (remainder to first recipient). |
| `record_withdrawal(withdrawal_id, handle_hash, dest, gross, net_fee, asset_sym)` | Admin | Debits creator balance and emits an immutable `WithdrawalReceipt`. |
| `get_creator_stats(handle_hash)` | Read-only | Returns `{ balance, total_received, total_withdrawn, tip_count }`. |
| `get_treat_count(handle_hash, treat_kind)` | Read-only | Returns total quantity received for a specific item (`tokens`, `meat`, `meathouse`). |
| `get_tip / get_group_receipt / get_goal / get_withdrawal / get_platform_fees` | Read-only | Query immutable receipts, goal totals, and accumulated platform fees. |

---

## Quick Start & Verification

### 1. Local Web App (Practice Mode — Zero Keys Required)

```bash
cp .env.example .env.local
npm install
npm run db:local       # starts local PGlite Postgres on 127.0.0.1:54330
npm run dev            # opens http://localhost:3000
```

In `STELLAR_MODE=practice`, every checkout offers a one-click **Simulate Stellar payment (Practice)** button and withdrawals settle automatically without touching real funds.

### 2. Soroban Smart Contract Build & Test

```bash
cargo test --manifest-path stellar/Cargo.toml
cd stellar && stellar contract build
```

### 3. Full Validation Suite

```bash
npm run typecheck
npm test
STELLAR_MODE=practice ALLOW_PRACTICE=true npm run build
```

---

## Environment Variables

See [`.env.example`](.env.example) for the complete list. Key Stellar variables:

| Variable | Description |
| --- | --- |
| `STELLAR_MODE` | `practice` (default locally), `testnet`, or `mainnet` |
| `STELLAR_TREASURY_PUBLIC` | Stellar `G...` treasury public key for receiving USDC/XLM |
| `STELLAR_TREASURY_SECRET` | Stellar `S...` treasury secret key for signing creator payouts |
| `ALLOW_PRODUCTION_EXECUTION` | Must be `true` before `mainnet` submits real transactions |
| `STELLAR_HORIZON_URL` | Optional Horizon endpoint override |
| `STELLAR_SOROBAN_RPC_URL` | Optional Soroban RPC endpoint override |
| `STELLAR_CONTRACT_ID` | Deployed `stuff-tips` Soroban contract ID |

---

## Drips Stellar Wave Contributor Roadmap


| # | Issue | Complexity | Points | Area |
| --- | --- | --- | --- | --- |
| 1 | Migrate Soroban `env.events().publish` to `#[contractevent]` macro | `trivial` | 100 | Soroban |
| 2 | Add copyable SEP-0007 URI & Stellar Expert link to creator receipt page | `trivial` | 100 | UI / Stellar |
| 3 | Add unit tests for `namedItems.ts` 7-decimal USDC/XLM calculations | `trivial` | 100 | Testing |
| 4 | Add Freighter browser wallet one-click sign & submit in `WalletPay` | `medium` | 150 | Wallet UX |
| 5 | Live XLM/USD price feed with 60s cache for checkout & preview | `medium` | 150 | Stellar Rail |
| 6 | Add `get_creator_item_breakdown` view & pagination to Soroban contract | `medium` | 150 | Soroban |
| 7 | Auto-poll Stellar Horizon for incoming memo payments in `WalletPay` | `medium` | 150 | Payments |
| 8 | On-chain Soroban `record_tip` sync worker after Horizon settlement | `high` | 200 | Soroban + API |
| 9 | Creator-side SEP-24 interactive anchor deposit/withdrawal flow | `high` | 200 | Anchors / Payouts |
| 10 | Multi-asset Soroban vault custody (direct USDC/XLM token transfers) | `high` | 200 | Soroban |

---

## Contributing & License

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for local validation commands and PR conventions (`Closes #<issue>`).
- MIT License — see [LICENSE](LICENSE).
