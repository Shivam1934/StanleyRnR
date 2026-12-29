# GAPS.md

Verification matrix for **Stanley RnR** after the Midnight Navy + Gold redesign, live API/route audit, and `node --test tests/mandatory.test.js` (8/8 PASS).

| Requirement / QA Case | Implementation | Verification | Status |
| --- | --- | --- | --- |
| PG-COM-01 to 03 (Login split-screen, Notifications, Profile) | `src/routes/web.js`, `views/pages/{login,notifications,profile}.ejs` | HTTP 200 + SSO & OTP flows verified | PASS |
| PG-HR-01 to 10 (Admin Dashboard & 9 CRUD screens) | `src/routes/web.js`, `views/pages/admin_*.ejs` | HTTP 200 across all 10 routes + design tokens applied | PASS |
| PG-MGR-01 to 06 (Manager Home, Budget, Nominate, Bulk, Approvals, Team) | `src/routes/web.js`, `views/pages/manager_*.ejs` | HTTP 200 across all 6 routes + inline Approve/Reject | PASS |
| PG-EMP-01 to 06 (Feed/Wall of Fame, Kudos, Rewards, Orders, Gamification, Surveys) | `src/routes/web.js`, `views/pages/{feed,kudos_new,rewards,rewards_orders,gamification,surveys}.ejs` | HTTP 200 + empty filter state verified | PASS |
| PG-FIN-01 to 03 (Read-only Budgets, Settlements, Audit Logs) | `src/routes/web.js`, `views/pages/finance_*.ejs` | HTTP 200 + CSV/XLSX exports fixed & verified (`200`) | PASS |
| QA-1 Concurrent redemption non-negative | `src/services/ledgerService.js`, `src/services/redemptionService.js`, SQLite triggers | `tests/mandatory.test.js` #1 | PASS |
| QA-2 Concurrent nominations exact budget | `src/services/budgetService.js`, `src/services/nominationService.js` | `tests/mandatory.test.js` #2 | PASS |
| QA-3 Rejection releases committed pts | `src/services/nominationService.js` | `tests/mandatory.test.js` #3 | PASS |
| QA-4 Self-kudos blocked (403) | `src/services/kudosService.js` | `tests/mandatory.test.js` #4 | PASS |
| QA-5 Daily cron idempotent re-run | `src/services/cronService.js` | `tests/mandatory.test.js` #5 | PASS |
| QA-6 Vendor 500 failover & refund | `src/services/redemptionService.js`, `src/services/mockIntegrations.js` | `tests/mandatory.test.js` #6 | PASS |
| QA-7 RBAC refusal across roles | `src/middleware/auth.js`, `src/routes/api.js`, `src/routes/web.js` | `tests/mandatory.test.js` #7 | PASS |
| AES-256-GCM voucher encryption | `src/utils/crypto.js` | `tests/mandatory.test.js` #0 | PASS |
| `POST /api/v1/ai/rewrite-citation` empty input validation | `src/routes/api.js` (Zod `min(3)`) | Returns HTTP 422 on empty text | PASS |

## Remaining External / Infrastructure Items (Require Environment Action)
1. **GitHub push & Render deploy:** Commit and push local changes to `main` so Render serves the updated UI and routes.
2. **Database persistence in production:** Replace ephemeral SQLite (`dev.db`) on Render Free with managed Postgres or a persistent disk.
3. **Production integrations & security:** Replace mock SSO, OTP (`123456`), email resend, vendor APIs, and AI Co-Writer; set `ENABLE_DEMO_SWITCHER=false` and strong `JWT_*` / `ENCRYPTION_KEY` secrets; enable CSP when Tailwind is compiled locally instead of loaded from CDN.
4. **Live Chrome visual click-through:** Requires enabling Chrome remote debugging (`chrome://inspect/#remote-debugging`).
