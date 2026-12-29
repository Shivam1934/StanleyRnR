# Build prompt: Stanley RnR (demo-ready prototype)

You are a senior full-stack developer. Build a working, demo-ready prototype of Stanley RnR, a single-client employee Rewards & Recognition app. First read the FRD (`Stanley_RnR_Standalone_Developer_FRD_v2 (1).md`) and all three diagrams in `images/`. The FRD is the source of truth; this prompt says how to build it. Do not stop for confirmation. Record any choice the FRD leaves open under "Assumptions" in README.md.

## 1. Stack and ground rules
(The FRD names no framework, so use this stack unless the project folder already has one.)
- Latest stable Laravel that runs on the installed PHP, Blade, Livewire, Tailwind, SQLite, portable to MySQL. Responsive web.
- REST API under `/api/v1` as in FRD 5.2, sharing the same service classes as the web pages.
- Database tables as in FRD 4. Add the extra tables the pages need (values, badges, challenges, surveys, kudos, reactions, comments, wishlist, catalogue, vendors, notifications, templates).
- Never update a wallet or budget with a blind UPDATE. Use an append-only ledger (also for budget movements), a DB transaction, `lockForUpdate()` and a unique idempotency key. SQLite ignores row locks, so also use conditional updates. No balance may go negative.
- Mock SSO, OTP, AI co-writer, vendors, email, chat and WhatsApp behind interfaces. No real credentials or personal data.
- Money and points are integers. Financial year is April to March. Times are IST.

## 2. Roles and security
- HR Admin, Manager (L1 to Ln), Employee, Finance/Auditor (read and export only). Approver is a manager or designation chosen by the award's approval rule.
- Login: mock SSO button and mobile OTP (`123456`), plus a demo role switcher that is enabled only locally.
- Server-side RBAC on every route and endpoint. API uses short-lived JWT (15 to 30 min) and HttpOnly refresh token.
- AES-256 encryption for voucher codes and PINs. Mask PII in the feed. Audit log is append-only with actor, IP, action and old/new JSON.

## 3. Business rules
- Nomination and approval: follow FRD 5.1 exactly (4 buckets: allocated, committed, debited, remaining). Frozen budget or insufficient points blocks it. Rejection needs a comment and releases committed points.
- Kudos: self-recognition blocked, monthly giver cap 500 points (configurable).
- Daily 09:00 IST job: match DOB and DOJ of active employees, lock against duplicate runs, idempotent ledger credit, feed post, greeting, run log. Re-running creates nothing new.
- Redemption: lock INR rate, reserve points, call primary vendor, fail over to the second, refund if both fail. On success encrypt the code, tag taxability by FY, add to settlement and payroll export.
- Policies: conversion rate, expiry days, carry-forward %, self-kudos toggle, giver cap, leaver rule (Forfeit, Encash, Transfer).
- Budget alerts at 80% and 95%. Manager nudge after 30 days without a nomination.
- Bulk Excel (employees and nominations): template, dry run, error file, confirm, then commit. Nominations: max 5 MB and 2,000 rows.

## 4. Pages
Build every page in FRD section 3 with every component and action listed there: PG-COM-01 to 03, PG-HR-01 to 10, PG-MGR-01 to 06, PG-EMP-01 to 06 and PG-FIN-01 to 03. Each page needs loading, empty, success and error states.

## 5. Seed data
One HR admin, one finance user, a manager hierarchy of 3 levels, 20 employees in 4 departments (some with birthday or joining date today), a FY budget with manager allocations, auto-approved and approval-required awards, values, badges, 20 catalogue items, 2 vendors (with a demo switch to make each fail), a survey and sample feed.

## 6. Execution plan (follow strictly)
### 6.1 Working rules
- Run `git init` if needed. `.gitignore` must exclude `.env`, `vendor`, `node_modules` and the database file.
- Create `TASKS.md` (each subtask: TODO, IN PROGRESS, DONE or BLOCKED) and `GAPS.md`.
- One subtask at a time: build, write tests, run new tests and the full suite, then review against the FRD and this prompt.
- A gap is anything missing, partial, untested or different from the requirement. Log it in `GAPS.md` with a fix plan, fix, retest and review again.
- A subtask is 100% complete only when its requirements work, all tests pass and it has no open gap. Then commit locally, one commit each: `git add -A && git commit -m "[T3.2] Description"`. Never commit unfinished or failing work. Never push.
- Never delete or weaken a test to make it pass.
- After 3 failed fix attempts: `git stash push -u -m "T-id blocked"`, mark BLOCKED with the reason, continue with independent subtasks and return later.

### 6.2 Tasks and subtasks
- **T1 Foundation:** 1.1 setup and layouts; 1.2 schema and models; 1.3 ledger and budget services; 1.4 mock integrations; 1.5 seed data
- **T2 Access:** 2.1 login (SSO mock, OTP); 2.2 RBAC and JWT; 2.3 audit logging
- **T3 HR setup:** 3.1 employee master; 3.2 bulk import; 3.3 budgets; 3.4 awards; 3.5 values, badges, challenges; 3.6 policies
- **T4 Manager:** 4.1 dashboard and statement; 4.2 single and team nomination with AI co-writer; 4.3 bulk nomination; 4.4 approvals; 4.5 team history and leaderboard
- **T5 Social:** 5.1 feed, reactions, comments; 5.2 kudos; 5.3 daily recognition job and console; 5.4 notifications and profile
- **T6 Rewards:** 6.1 catalogue, search, filters, wishlist; 6.2 checkout and failover; 6.3 order history, code reveal, resend; 6.4 catalogue and vendor control
- **T7 Engagement:** 7.1 gamification, streaks, leaderboard; 7.2 surveys and eNPS
- **T8 Insight:** 8.1 HR dashboard; 8.2 reports and exports; 8.3 finance pages; 8.4 roles matrix and audit explorer
- **T9 Finish:** 9.1 policy effects (expiry, carry-forward, leaver); 9.2 responsive polish; 9.3 end-to-end tests; 9.4 README and demo script

Split any subtask further if it is large.

### 6.3 Final gap review
Run `php artisan migrate:fresh --seed` and all tests. In `GAPS.md`, map every page ID, API endpoint, business rule and QA case to its code, test and PASS or FAIL. For each FAIL, plan a new subtask, complete it under 6.1 and review again, until everything is PASS or BLOCKED with a reason.

If time is short, finish T1 to T6 first and state honestly what is left.

## 7. Mandatory tests
1. Concurrent double-click redemption never gives a negative balance.
2. Two concurrent nominations against the exact remaining budget: only one succeeds.
3. Rejection releases committed points.
4. Self-kudos returns 403 or 422.
5. Re-running the daily job creates no duplicates.
6. A vendor 500 triggers failover or wallet refund.
7. Each role is refused other roles' pages and endpoints.

## 8. Deliverables
Working app, README (run steps, demo logins, assumptions, everything mocked), 5-minute demo script, `TASKS.md`, `GAPS.md`, `git log --oneline` output and the real test results.
