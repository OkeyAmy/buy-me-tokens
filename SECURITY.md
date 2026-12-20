# Security Policy

## Supported Versions

Security updates are applied to the latest `main` branch of **Buy Me Tokens** (both the Next.js application and the `stellar/` Soroban smart contract).

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, email `security@buy-me-tokens.app` with:
- A clear description of the vulnerability and affected component (web app, API route, or Soroban contract).
- Steps to reproduce or a proof of concept.
- Potential impact and any suggested remediation.

We will acknowledge receipt within 48 hours and work with you on a coordinated fix and disclosure.

## Operational Safeguards

- `STELLAR_MODE=mainnet` requires `ALLOW_PRODUCTION_EXECUTION=true` before any transaction is signed or submitted.
- Never commit `.env.local`, `STELLAR_TREASURY_SECRET`, or `SESSION_SECRET`.
- All withdrawal requests require a single-use 6-digit email verification code and are serialized via PostgreSQL row locks.
