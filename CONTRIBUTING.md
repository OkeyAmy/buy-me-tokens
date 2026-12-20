# Contributing to Buy Me Tokens

Thank you for contributing to **Buy Me Tokens** — a Stellar-native creator support platform ("Buy me tokens, meat, and meathouse stuff") participating in the **Drips Stellar Wave Program**.

## Getting Started

1. Fork the repository and create a topic branch from `main` (e.g. `feat/freighter-wallet-submit` or `fix/soroban-events`).
2. Copy `.env.example` to `.env.local` (defaults to `STELLAR_MODE=practice` so no keys are required locally).
3. Install dependencies and start the local database:
   ```bash
   npm install
   npm run db:local
   npm run dev
   ```

## Local Validation Commands

Before opening a pull request, run every check below locally and confirm they all pass with zero errors:

```bash
# 1. Soroban smart contract tests & WASM build
cargo test --manifest-path stellar/Cargo.toml
cd stellar && stellar contract build

# 2. TypeScript type-check & Vitest suite
npm run typecheck
npm test

# 3. Production Next.js build check
STELLAR_MODE=practice ALLOW_PRACTICE=true npm run build
```

## Pull Request Conventions

- **Link the issue**: Include `Closes #<issue-number>` in your PR description so GitHub and Drips Stellar Wave automatically link and track your contribution.
- **Keep PRs focused**: One issue per pull request, matching the scope and acceptance criteria in the issue description.
- **Test coverage**: Add or update Vitest (`tests/`) or Cargo (`stellar/contracts/stuff-tips/src/lib.rs`) tests for every behavioral change.
- **100% Stellar-native**: Keep all payment, payout, and smart-contract changes built on `@stellar/stellar-sdk` and Soroban SDK v23 (`wasm32v1-none`).
- **No secrets**: Never commit `.env.local`, Stellar secret keys (`S...`), or local database files.

## Drips Stellar Wave Issues

See [`docs/WAVE_ISSUES.md`](docs/WAVE_ISSUES.md) for the curated list of `trivial` (100 pts), `medium` (150 pts), and `high` (200 pts) issues. Comment on an issue before starting work so maintainers can assign it cleanly.

Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in all discussions and reviews.
