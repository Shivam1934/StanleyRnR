# Stanley RnR — Standalone Employee Rewards & Recognition Prototype

A demo-ready, single-client Rewards & Recognition platform built with **Node.js + Express + SQLite + Prisma + EJS + Tailwind CSS**.

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env

# 3. Push schema & generate Prisma client
npm run db:push
npm run db:generate

# 4. Seed demo data (idempotent)
npm run db:seed

# 5. Start the server
npm start
# Opens at http://localhost:3000
```

## Run Mandatory QA Tests

```bash
npm test
```

## Demo Login Accounts

Use the **Corporate SSO** tab (or the local-only Demo Role Switcher dropdown in the top bar):

| Role | Name | Email | Mobile (OTP: `123456`) | Landing Page |
| --- | --- | --- | --- | --- |
| **HR Admin** | Priya Menon | `hr@stanley.com` | `9800000001` | `/admin/dashboard` |
| **Finance / Auditor** | Arvind Krishnan | `finance@stanley.com` | `9800000002` | `/finance/budgets` |
| **L3 VP** | Rajesh Nair | `vp@stanley.com` | `9800000010` | `/manager/dashboard` |
| **L2 Approver / Director** | Meera Iyer | `dir@stanley.com` | `9800000011` | `/manager/dashboard` |
| **L1 Manager (ENG)** | Vikram Deshmukh | `mgr1@stanley.com` | `9800000012` | `/manager/dashboard` |
| **L1 Manager (SALES)** | Sneha Kulkarni | `mgr2@stanley.com` | `9800000013` | `/manager/dashboard` |
| **Employee** | Aarav Sharma | `employee@stanley.com` | `9800000101` | `/feed` |

## Pages Implemented (All 28 FRD Pages)

- **Shared (`PG-COM-01` to `03`)**: `/login`, `/notifications`, `/profile`
- **HR Admin (`PG-HR-01` to `10`)**: `/admin/dashboard`, `/admin/employees`, `/admin/budgets`, `/admin/awards`, `/admin/gamification`, `/admin/policies`, `/admin/cron`, `/admin/catalogue`, `/admin/security`, `/admin/reports`
- **Manager (`PG-MGR-01` to `06`)**: `/manager/dashboard`, `/manager/budget`, `/manager/nominate`, `/manager/nominate/bulk`, `/manager/approvals`, `/manager/team`
- **Employee (`PG-EMP-01` to `06`)**: `/feed`, `/kudos/new`, `/rewards`, `/rewards/orders`, `/gamification`, `/surveys`
- **Finance / Auditor (`PG-FIN-01` to `03`)**: `/finance/budgets`, `/finance/settlements`, `/finance/audit-logs`

## Ledger & Security Guardrails

- Append-only `point_ledger` and `budget_ledger` with unique `idempotency_key`.
- Atomic conditional updates (`gte` checks) + SQLite `BEFORE UPDATE` triggers prevent negative wallet balances and negative manager budget buckets even under concurrent requests.
- Short-lived JWT access tokens (`15m`) + rotated HttpOnly refresh tokens.
- Server-side RBAC on every web route and `/api/v1` endpoint.
- AES-256-GCM encryption for voucher codes and PINs (`src/utils/crypto.js`).
- Append-only `audit_logs` capturing actor, role, IP, module, action, and before/after JSON.
- PII masking (`maskEmail`, `maskMobile`) on public `/api/v1/feed` responses.

## Assumptions & Mocked Integrations

All external integrations are isolated behind clean interfaces in `src/services/mockIntegrations.js`:
1. **SSO (`ssoProvider`)**: Mock Entra ID / SAML / Google / Okta assertion check.
2. **OTP (`otpProvider`)**: Demo OTP code is always `123456`.
3. **AI Co-Writer (`aiCoWriterProvider`)**: Deterministic citation polishing helper; human review required.
4. **Voucher Aggregators (`voucherVendorProvider`)**: `VENDOR_PRIMARY` (Qwikcilver Mock) and `VENDOR_SECONDARY` (Xoxoday Mock) with a live `Simulate HTTP 500` toggle in `/admin/catalogue` to demo automatic failover and double-outage wallet refund.
5. **Notifications (`notifierProvider`)**: Mock Email / Chat / WhatsApp dispatch.
6. **Stack**: Preserved the existing workspace stack (`Node.js + Express + SQLite + Prisma + EJS + Tailwind`).
7. **Fiscal Year & Timezone**: Indian Financial Year (April–March) and `Asia/Kolkata` (IST).
