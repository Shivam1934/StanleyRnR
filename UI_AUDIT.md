# UI Audit: Stanley RnR Prototype

This document audits the current UI implementation across the prototype and identifies generic AI-generated patterns (gradients, glassmorphism, oversized KPI cards, marketing hero banners, purple/indigo themes, emojis as icons, etc.) to be replaced with a professional enterprise internal tool design (white surfaces, clean grey background, IBM Plex Sans typography, 4-6px border radius, crisp borders, tabular numbers, dense data tables).

---

## 1. Global / Shared Issues to Eliminate
- **Gradients & Glows:** Remove all `bg-gradient-to-r`, `shadow-lg`, glowing hover effects, and decorative gradient badges.
- **Typography & Colors:** Replace indigo/purple accent themes with a crisp enterprise slate/neutral palette and a single restrained primary action color (e.g. Stanley industrial deep blue/charcoal or professional slate blue `#0F172A`).
- **Cards over Tables:** Replace card-heavy list views with dense, clean HTML data tables featuring sorting and filters.
- **KPI Bloat:** Replace oversized KPI hero cards with compact summary widgets and clear tabular numbers.
- **Icons:** Remove all emojis used as UI icons; use clean Lucide SVG icons or crisp text where appropriate.
- **Radius & Borders:** Change large rounded corners (`rounded-2xl`, `rounded-3xl`) to enterprise small radius (`rounded` or `rounded-md`, 4px to 6px) with clean `border border-neutral-200` borders.

---

## 2. Page-by-Page Audit

### Auth & Navigation
- **`/login`**: Currently has hero card styling, large badge icons, and gradient buttons. Needs a clean, centered enterprise login box on a light grey background (`bg-neutral-100`).
- **Sidebar & Layout**: Remove shadow-heavy floats; replace with a clean 240px fixed left sidebar (`bg-white border-r border-neutral-200`) and structured top bar.

### HR Admin Portal (`/admin/*`)
- **Dashboard (`/admin` & `/admin/dashboard`)**: Remove oversized KPI grids with glowing icons. Replace with standard data summary tables and a budget status bar split into committed, debited, and remaining.
- **Employees (`/admin/employees`)**: Ensure clean table layout with dense rows, 14px IBM Plex Sans, and crisp modal dialogs.
- **Budgets (`/admin/budgets`)**: Clean up budget allocation and reallocation tables.
- **Awards & Gamification**: Replace decorative card grids with structured configuration tables.
- **Catalogue & Security**: Replace generic styling with standard enterprise management tables.

### Manager & Approver Portals (`/manager/*`, `/approver/*`)
- **Manager Dashboard (`/manager`)**: Remove oversized metric cards. Use compact horizontal budget bars and dense tables for direct reports and pending nominations.
- **Approvals (`/approver/nominations`)**: Dense action queue table with clear Approve/Reject buttons and inline comment fields.

### Employee Portal (`/employee/*` & `/kudos/*` & `/rewards/*`)
- **Employee Dashboard (`/employee`)**: Simple personal points summary, clean point breakdown, and straight list of recent activity.
- **Feed (`/kudos`)**: Simple chronological list with sender/recipient names, points, and message text (no card blobs).
- **Rewards Catalogue (`/rewards`)**: Clean product grid with clear point pricing, category filters, and instant denomination selection.
- **Orders (`/rewards/orders`)**: Clean table of redeemed vouchers with one-click copy buttons for codes and PINs.
- **API Explorer (`/admin/api-explorer`)**: Clean mono font request/response viewer.

---
