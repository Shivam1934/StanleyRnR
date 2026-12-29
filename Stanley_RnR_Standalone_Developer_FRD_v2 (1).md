| TECHNICAL FUNCTIONAL REQUIREMENTS DOCUMENT (FRD) • FOR DEVELOPERS & QA<br>Stanley RnR —Application<br>Engineering & Developer FRD (v2.0)<br>Database Schema, Workflow Diagrams, State Machines, Complete Profile-Wise Page Definitions, REST API Contracts, Security & QA Checklist. |
| --- |

| Document Metadata | Value |
| --- | --- |
| **Client / Tenant** | Stanley (Standalone Single-Client Dedicated Application — Non-SaaS) |
| **Version & Date** | Version 1.0 \| December 22, 2026 |

**1\. Architecture Principles & Ledger Guardrail**

| Non-Negotiable Engineering Rule — Financial Ledger Integrity: Never update user wallet balances or manager budget balances with blind UPDATE queries. Every point movement and budget reservation MUST be written to an append-only ledger table inside a DB transaction using row-level locking (SELECT ... FOR UPDATE) and a unique idempotency\_key. |
| --- |

**2\. Visual Application Workflows (Swimlane Diagrams)**

**2.1 Budget Allocation, Nomination & Approval Lifecycle**

![](images/Stanley_RnR_Standalone_Developer_FRD_v2-1-image1.png)

**2.2 Daily Cron Auto-Recognition (DOB / DOJ)**

![](images/Stanley_RnR_Standalone_Developer_FRD_v2-1-image2.png)

**2.3 Reward Redemption, Multi-Vendor Failover & FY Tax Tracking**

![](images/Stanley_RnR_Standalone_Developer_FRD_v2-1-image3.png)

**3\. Profile-Wise Page Definitions (Frontend Routes & UI Specs)**

Every route, component, and role guard to be implemented by the frontend team and enforced server-side via RBAC.

**Shared / Global Pages (All Authenticated Profiles)**

| Page ID & Name | Route | Key UI Components & Actions |
| --- | --- | --- |
| **PG-COM-01<br>Login / SSO** | /login | Stanley corporate SSO button (Entra ID / SAML / Google / Okta), Mobile OTP login tab for frontline staff, session expiry toast, forgot/help link. |
| **PG-COM-02<br>Notifications Center** | /notifications | Unread/Read filter, approval requests, award received alerts, milestone wish notices, mark-all-read action. |
| **PG-COM-03<br>My Profile & Wallet** | /profile | Employee card (name, dept, grade, manager), live Points Balance + INR value, bank-statement Point Ledger tab, Earned Badges & Level progress bar. |

**Profile 1: HR / Super Admin (Stanley) — Pages**

| Page ID & Name | Route | Purpose, Key Components & Primary Actions |
| --- | --- | --- |
| **PG-HR-01<br>Executive HR Dashboard** | /admin/dashboard | KPI cards (Total FY Budget, Allocated, Debited, Remaining, Participation %, Active Awards), department spend chart, pending alerts (80%/95% budget threshold), quick action shortcuts. |
| **PG-HR-02<br>Employee & Hierarchy Master** | /admin/employees | Searchable table (Emp Code, Name, Dept, Grade, L1–Ln Manager, DOB, DOJ, Status). Actions: Add Employee, Edit, Deactivate/Exit, Bulk Excel Import (dry-run validation + error XLSX download). |
| **PG-HR-03<br>Budget Management** | /admin/budgets | Annual Program Budget creation (FY Apr–Mar), Manager/Dept sub-allocation table (Allocated / Committed / Debited / Remaining), Top-up, Reallocate, Freeze/Unfreeze toggle, export statement. |
| **PG-HR-04<br>Awards Master** | /admin/awards | List & CRUD form for Monetary / Non-Monetary awards, cadence (Daily–Yearly), Individual / Team scope, points value, company value tag, Approval toggle & approver role mapping (L2+ / Designation). |
| **PG-HR-05<br>Values, Badges & Gamification** | /admin/gamification | CRUD for core company values, badge icons & unlock criteria, Bronze–Platinum level thresholds, streak rules, and Challenge/Leaderboard campaign builder. |
| **PG-HR-06<br>Point Conversion & Policy** | /admin/policies | Global point-to-INR conversion ratio (e.g., 1 Pt = ₹1), wallet expiry days, carry-forward %, self-kudos block toggle, monthly giver cap, and leaver balance rule (Forfeit / Encash / Transfer). |
| **PG-HR-07<br>Cron & Templates Console** | /admin/cron | Daily Birthday & Work Anniversary template editor (Email/Feed/Chat), cron run history logs (records scanned, succeeded, failed), manual re-trigger button. |
| **PG-HR-08<br>Catalogue & Vendor Control** | /admin/catalogue | Enable/disable brand categories by location, view aggregator API health & prepaid escrow balance alert, manage markup visibility. |
| **PG-HR-09<br>Roles, RBAC & Audit Logs** | /admin/security | Role permission matrix CRUD (HR Admin, Manager, Employee, Finance/Auditor) + read-only searchable Audit Log (actor, IP, action, old/new JSON diff). |
| **PG-HR-10<br>Reports & Analytics Hub** | /admin/reports | Filterable report center with CSV/Excel export: Employee Master, Budget Statement, Adoption/Participation, Fairness/Equity view, Redemptions, and FY Taxable Perquisite Report. |

**Profile 2: Managers (L1 to Ln) — Pages**

| Page ID & Name | Route | Purpose, Key Components & Primary Actions |
| --- | --- | --- |
| **PG-MGR-01<br>Manager Dashboard** | /manager/dashboard | Team Budget Summary (Allocated / Committed / Debited / Remaining), pending approvals badge, team recognition activity, 30-day nudge alert if inactive, quick 'Nominate Now' CTA. |
| **PG-MGR-02<br>My Budget Statement** | /manager/budget | Detailed 4-bucket budget statement for own/team allocations with transaction-level drill-down (nomination ID, employee, award, pts debited/committed, status). CSV/Excel export. |
| **PG-MGR-03<br>Nominate Employee (Single)** | /manager/nominate | Select Award (shows points & whether auto-approved), search/select single employee or team group, citation box with 'Polish with AI Co-Writer' button (human review required), budget check preview, Submit. |
| **PG-MGR-04<br>Bulk Excel Nomination** | /manager/nominate/bulk | Download Excel template, upload XLSX (max 5 MB / 2,000 rows), dry-run validation summary table (valid vs. failed rows), download error sheet, confirm commit. |
| **PG-MGR-05<br>Approvals Queue (L2+ / Role)** | /manager/approvals | Inbox of pending nominations awaiting review. Displays nominator, recipient, award, pts, citation, and budget impact. Approve / Reject buttons with mandatory comment on rejection. |
| **PG-MGR-06<br>Team History & Feed** | /manager/team | Past nominations submitted by the manager (status filter: Auto-Approved / Pending / Approved / Rejected) + team recognition leaderboard. |

**Profile 3: Employee — Pages**

| Page ID & Name | Route | Purpose, Key Components & Primary Actions |
| --- | --- | --- |
| **PG-EMP-01<br>Home / Social Feed** | /feed | Live company recognition timeline, birthday/work-anniversary celebration cards, value tags, reactions, comments, quick 'Give Kudos' modal trigger, top widget showing wallet balance. |
| **PG-EMP-02<br>Give Peer Kudos** | /kudos/new | Modal/page to select a peer (self-recognition blocked), tag company value, pick optional GIF/badge, enter appreciation note (AI Co-Writer optional), submit. |
| **PG-EMP-03<br>Rewards Catalogue** | /rewards | Amazon-style marketplace: search bar + autocomplete, sort dropdown, left-rail faceted filters (Category, Points Range, Brand, Delivery Type, 'Within My Balance' toggle, In-Stock, Tax-Exempt), denomination selector, Wishlist heart. |
| **PG-EMP-04<br>Checkout & Order History** | /rewards/orders | Cart/instant checkout preview (locked INR conversion rate, pts deducted, tax tag) + Order History table with encrypted voucher code reveal, PIN copy button, status badge, and Resend button. |
| **PG-EMP-05<br>Gamification & Leaderboard** | /gamification | Personal level progress (Bronze→Platinum), earned/locked badges, active recognition streak counter, open Challenges/Quests, and Department Leaderboard. |
| **PG-EMP-06<br>Surveys & eNPS** | /surveys | Anonymous pulse survey / eNPS cards (1–3 quick questions) with completion status. |

**Profile 4: Finance & Auditors (Read / Export Only) — Pages**

| Page ID & Name | Route | Purpose, Key Components & Primary Actions |
| --- | --- | --- |
| **PG-FIN-01<br>Budget & Spend Overview** | /finance/budgets | Read-only view of annual program budgets, department utilisation %, committed vs. debited totals, and freeze status. |
| **PG-FIN-02<br>Voucher Settlement & Tax** | /finance/settlements | Redemption-wise vendor settlement logs, FY (Apr–Mar) employee taxable perquisite summary, and downloadable payroll export (CSV/Excel). |
| **PG-FIN-03<br>Audit Log Explorer** | /finance/audit-logs | Read-only, filterable log of all budget edits, point adjustments, role changes, and approvals (actor, timestamp, IP, before/after diff). |

**4\. Core Database Schema (Key Entities)**

| Table Name | Primary / Foreign Keys | Key Columns & Technical Constraints |
| --- | --- | --- |
| **employees** | PK: id (UUID) \| UK: emp\_code | full\_name, email (UK), mobile, dob (DATE), doj (DATE), department\_id, location\_id, grade, manager\_id (self-FK), designation, status ENUM(ACTIVE, INACTIVE, EXITED), role\_id (FK), sso\_subject\_id. |
| **roles\_permissions** | PK: id \| UK: role\_code | role\_name (HR\_ADMIN, MANAGER, EMPLOYEE, FINANCE\_AUDITOR), permissions\_json (RBAC matrix). |
| **program\_budgets** | PK: id (UUID) | name, fiscal\_year (FY26-27), total\_amount\_pts (BIGINT), allocated\_pts, remaining\_unallocated\_pts, status ENUM(ACTIVE, FROZEN, CLOSED), alert\_threshold\_pct. |
| **manager\_budgets** | PK: id (UUID) \| FK: manager\_id | allocated\_pts, committed\_pts, debited\_pts, remaining\_pts (>= 0), is\_frozen (BOOL), updated\_at. |
| **awards\_master** | PK: id (UUID) \| UK: award\_code | title, category ENUM(MONETARY, NON\_MONETARY), cadence, scope ENUM(INDIVIDUAL, TEAM), points\_value, approval\_required (BOOL), approver\_type, approver\_ref, value\_tag, is\_active. |
| **nominations** | PK: id (UUID) \| FK: award\_id | batch\_id (nullable UUID), citation\_text, ai\_assisted (BOOL), status ENUM(DRAFT, PENDING\_APPROVAL, APPROVED, REJECTED, AUTO\_APPROVED), current\_approver\_id, total\_pts. |
| **nomination\_recipients** | PK: id \| FK: nomination\_id, emp\_id | pts\_awarded (INT), wallet\_tx\_id (FK -> point\_ledger.id). Unique (nomination\_id, employee\_id). |
| **point\_ledger** | PK: id \| UK: idempotency\_key | employee\_id, tx\_type, pts\_delta (SIGNED INT), balance\_after (BIGINT), reference\_type, reference\_id, fy\_code, created\_by, created\_at (IMMUTABLE). |
| **redemptions** | PK: id \| UK: idempotency\_key | employee\_id, catalogue\_sku, brand\_name, pts\_debited, locked\_inr\_rate, inr\_value, vendor\_id, status ENUM(PENDING, RESERVED, ISSUED, FAILED, REFUNDED), voucher\_code\_enc, voucher\_pin\_enc, is\_taxable, fy\_code. |
| **policy\_config** | PK: id \| UK: config\_key | config\_value\_json (point\_to\_inr\_ratio: 1.0, self\_kudos\_blocked: true, peer\_monthly\_cap\_pts: 500, leaver\_policy: 'FORFEIT', wallet\_expiry\_days: 365). |
| **audit\_logs** | PK: id (BIGSERIAL) | actor\_id, actor\_role, ip\_address, module, action, entity\_id, old\_value\_json, new\_value\_json, created\_at (APPEND-ONLY). |
| **cron\_job\_logs** | PK: id (UUID) | job\_name, run\_date, records\_scanned, records\_succeeded, records\_failed, error\_summary\_json, status. |

**5\. State Machines, Transactions & REST API Summary**

**5.1 Budget & Nomination Transaction Logic**

| 1\. Validate employee(s) ACTIVE, nominator != recipient (if blocked).<br>2\. required\_pts = award.points\_value \* recipient\_count.<br>3\. Begin DB Tx -> SELECT \* FROM manager\_budgets WHERE manager\_id = :mid FOR UPDATE;<br>4\. Assert (is\_frozen == false) AND (remaining\_pts >= required\_pts).<br>5\. IF approval\_required == FALSE -> debited\_pts += required\_pts; remaining\_pts -= required\_pts; credit point\_ledger; AUTO\_APPROVED.<br>6\. ELSE -> committed\_pts += required\_pts; remaining\_pts -= required\_pts; PENDING\_APPROVAL; notify approver.<br>7\. On APPROVE -> committed\_pts -= required\_pts; debited\_pts += required\_pts; credit point\_ledger.<br>8\. On REJECT -> committed\_pts -= required\_pts; remaining\_pts += required\_pts; REJECTED. |
| --- |

**5.2 REST API Contract Summary (Base Path: /api/v1)**

| Domain | Method & Endpoint | Role Access | Purpose |
| --- | --- | --- | --- |
| **Auth** | POST /auth/sso/callback \| /auth/otp/send & verify | Public | SAML/OIDC or mobile OTP -> JWT access + HttpOnly refresh token. |
| **Employees** | GET /employees \| POST /employees/bulk-import | HR\_ADMIN | Search/filter + async Excel upload for Employee Master & hierarchy. |
| **Budgets** | POST /budgets/annual \| /allocate \| GET /statement | HR\_ADMIN, MANAGER | Create FY budget, allocate to managers, fetch live 4-bucket statement. |
| **Awards** | CRUD /awards | HR\_ADMIN | Manage monetary/non-monetary awards, cadence & approval rules. |
| **Nominations** | POST /nominations \| /bulk \| /{id}/decision | MANAGER, APPROVER | Single, bulk Excel (dry-run/commit), approve/reject with comment. |
| **AI Co-Writer** | POST /ai/rewrite-citation | MANAGER, EMPLOYEE | Stateless rewrite of rough bullet + value\_tag (human review mandatory). |
| **Feed & Kudos** | GET /feed \| POST /kudos \| POST /feed/{id}/react | ALL | Cursor-paginated feed; send kudos (self-block & monthly cap). |
| **Catalogue** | GET /catalogue/items \| POST /redemptions \| GET /my | ALL | Faceted search/filter; checkout requires Idempotency-Key header. |
| **Admin CRUD** | PUT /admin/policies \| GET /audit-logs \| /reports/{type} | HR\_ADMIN, AUDITOR | Policy updates, read-only audit logs, CSV/XLSX report exports. |

**6\. Security, NFRs & Mandatory QA Test Cases**

- **Security:** Short-lived JWT (15–30 min), server-side RBAC on every endpoint, TLS 1.2+, AES-256 encryption for voucher codes/PINs, PII masking in public feed responses.
- **QA Test Cases:** (1) Concurrent double-click redemption never causes negative balance; (2) Concurrent nominations against exact remaining budget allow only one to succeed; (3) Rejected nomination cleanly releases committed\_pts; (4) Self-kudos blocked (403/422); (5) Cron re-run produces zero duplicates; (6) Vendor 500 triggers failover or wallet refund.