# Slush Operations & Intelligence Platform — UI/UX Specification

**Document ID:** `SLUSH-UX-004`  
**Version:** `1.0.0`  
**Status:** Approved Baseline for Implementation  
**Last Updated:** `2026-12-16`  
**Frontend Stack:** Next.js App Router (PWA) + React + TypeScript + Tailwind CSS + `shadcn/ui` (`packages/ui`)  
**Parent Documents:** [01-prd.md](file:///home/pushan/Projects/slush/docs/01-prd.md), [02-system-architecture.md](file:///home/pushan/Projects/slush/docs/02-system-architecture.md), [03-database-design.md](file:///home/pushan/Projects/slush/docs/03-database-design.md)

---

## 1. Design Philosophy & Aesthetic Direction

### 1.1 Core Principles
1. **Operational Precision Over Enterprise Clutter:** Venue volunteers and leads operate under real time pressure on phones and tablets. The interface replaces multi-column enterprise HR spreadsheets with high-contrast action cards, clear capacity gauges, and zero-click visibility for "Where do I report next?"
2. **Dark-First Control Aesthetic:** Deep navy/charcoal canvases cut glare inside dark event halls (Messukeskus-style lighting) while preserving crisp readability.
3. **Role-Isolated Experiences:** One Next.js app hosts distinct route groups (`(volunteer)`, `(lead)`, `(staff)`, `(attendee)`) backed by one `packages/ui` design system so each role only sees its permitted tools and mental model.
4. **Restrained Motion & Instant Feedback:** Zero decorative animations; optimistic loading states paired with strict server-verified confirmation banners for atomic bookings (`Booked`, `Blocked: Coverage`, `Idempotent Replay`).

---

## 2. Design Tokens & Shared Component System (`packages/ui`)

### 2.1 Color Palette (CSS Variables)

| Token | Hex | Usage |
| :--- | :--- | :--- |
| `--bg-canvas` | `#090D16` | Global application backdrop |
| `--bg-surface` | `#111827` | Cards, panels, navigation rail |
| `--bg-elevated` | `#172033` | Modals, active row highlights, confirmation drawers |
| `--border-hairline` | `#1F2A3C` | 1px card/table dividers (replaces heavy shadows) |
| `--text-primary` | `#F8FAFC` | Headings, active shift titles, primary KPIs |
| `--text-secondary` | `#94A3B8` | Metadata, sub-labels, inactive tabs |
| `--accent-primary` | `#FF2E93` | Slush-inspired magenta primary CTA, active focus, unread urgent indicator |
| `--accent-secondary` | `#7C3AED` | Electric violet for AI Assistant & MCP connector badges |
| `--status-safe` | `#10B981` | Confirmed booking, checked in, coverage $\ge C_{\min}$, onboarding 100% |
| `--status-warn` | `#F59E0B` | Pending review, near-capacity shift, low coverage margin ($= C_{\min}$), onboarding incomplete |
| `--status-danger` | `#EF4444` | Blocked meal slot ($< C_{\min}$), understaffed shift, critical issue, emergency notice |

### 2.2 Typography & Layout Grid

- **UI Font:** `Inter` (`400`, `500`, `600`, `700`) — tight tracking on headings (`-0.02em`).
- **Tabular / Mono Font:** `JetBrains Mono` (`tabular-nums`) for all time slots (`09:00–12:00`), capacities (`6 / 8`), completion percentages (`86%`), and badge codes.
- **Breakpoints:**
  - `sm` (`< 768px`): Mobile PWA layout with sticky 5-item bottom tab bar (`Home`, `Shifts`, `Meals`, `QR / Check-in`, `AI`) + slide-out secondary menu.
  - `md` (`768px – 1279px`): Tablet / Lead Desk layout with collapsible left icon rail.
  - `lg` (`>= 1280px`): Staff Operations Command desktop layout (`240px` left sidebar + `12-col` responsive CSS grid).

### 2.3 Core Reusable Domain Components (`packages/ui`)

| Component | Purpose | Key Visual States |
| :--- | :--- | :--- |
| `StatusBadge` | Uniform status pills across lifecycles | Application (`SUBMITTED`, `ACCEPTED`, `ONBOARDED`), Shift (`OPEN`, `FULL`, `IN_PROGRESS`), Meal (`SAFE`, `BLOCKED_COVERAGE`) |
| `CapacityBar` | Displays `booked / capacity` with optional $C_{\min}$ marker | Green (`>= 80%` staffed), Amber (`50–79%`), Red (`< 50%` understaffed) |
| `ShiftTimelineCard` | Displays shift time, team, area, location, Lead contact, and action CTA | `Eligible`, `Locked: Complete Onboarding`, `Overlap Conflict`, `Booked` |
| `MealSlotCard` | Displays meal window, location, remaining seats, and shift coverage impact | `Safe to Book`, `Blocked: Drops Info Desk below 4/4` (with `Request Lead Override` badge for Leads) |
| `QrPassModal` | Renders short-lived signed QR pass (`5-min` TTL countdown ring + refresh button) | Shows badge code + refresh countdown; explicitly notes zero PII encoded in QR |
| `ConfirmationActionSheet` | Mandatory pre-commit review drawer for AI/MCP-suggested or destructive bookings | Shows exact time, location, cancellation policy, and `Confirm Booking` button |
| `DemoPersonaSwitcher` | Top-bar dev/demo switcher (strictly labeled **Synthetic Demo Sandbox**) | Instant switch among the 8 seeded demo personas |

---

## 3. Information Architecture & Route Groups

| Role Experience | Route Prefix | Primary Navigation Items |
| :--- | :--- | :--- |
| **Auth & Onboarding Entry** | `/login`, `/apply`, `/oauth/consent` | Sign in, Demo Persona Picker, Application Wizard, OAuth 2.1 Scope Consent |
| **Volunteer PWA** | `/volunteer/*` | `Home`, `My Onboarding`, `My Shifts`, `Meals`, `Volunteer Events`, `Announcements`, `AI Assistant`, `Profile` |
| **Volunteer Lead Console** | `/lead/*` | `Overview`, `My Team`, `Shift Management`, `Attendance & QR`, `Meal Coordination`, `Event Management`, `Announcements`, `Issues & Escalations`, `AI Assistant` |
| **Staff & Team Lead Hub** | `/staff/*` | `Operations Command`, `Applications & Onboarding`, `Cross-Team Coverage`, `Catering & Meals`, `Events`, `Knowledge Base`, `Announcements`, `Audit & Reports`, `AI Assistant` |
| **Attendee Portal** | `/attendee/*` | `Discover Events`, `Venue & FAQ`, `My Schedule (Demo)`, `AI Assistant`, `Connect Claude / ChatGPT (MCP)` |

---

## 4. Screen-by-Screen Specifications & Wireframes

### 4.1 Auth, Demo Switcher & Volunteer Application (`/login`, `/apply`)

- **Purpose (`[P0]`):** Authenticate users or switch between deterministic synthetic accounts (`admin`, `staff`, `lead.prod`, `vlead.info`, `vol.prod`, `vol.mktg`, `attendee`, `auditor`), and let new volunteers submit privacy-minimized applications.
- **Application Wizard Steps:**
  1. **Basics:** Full name, email, optional phone, country, preferred communication language.
  2. **Interests & Availability:** Preferred Slush teams (`Production`, `Marketing`, etc.), preferred roles, skills tags, general event-day availability.
  3. **Safety & Privacy Consent:** Conditional emergency contact (collapsed with explicit purpose notice) + mandatory GDPR consent checkbox (`consent_records`).
- **Validation & Edge States:** Inline Zod validation matching backend DTOs; saves `DRAFT` locally or server-side; submitting locks fields and displays timeline badge `Submitted -> Under Review`.

---

### 4.2 Volunteer Home Screen (`/volunteer`) — Mobile-First Hero

Designed so a volunteer opens the PWA at 08:30 and sees **where to report next** immediately without navigating multiple menus.

```text
+-----------------------------------------------------------------------+
| SLUSH OPS  [Production Volunteer]        [Demo Switcher]  [QR Pass]   |
+-----------------------------------------------------------------------+
| ! URGENT ANNOUNCEMENT (Production · 12m ago)            [Acknowledge] |
|   Badge scanning tablets updated at Info Point 2 — arrive 10m early.  |
+-----------------------------------------------------------------------+
| NEXT SHIFT (Starts in 42 min)                    [CONFIRMED]          |
| Information Desk · Main Event, Info Point 2                           |
| Thu 18 Nov · 09:00–12:00   Lead: Alex Morgan (vlead.info)             |
| [Show Check-In QR]   [View Desk Instructions]                         |
+-----------------------------------------------------------------------+
| ONBOARDING: 100% Complete [OK]   |  NEXT MEAL: Lunch 12:30–13:00 [OK] |
| Shift booking unlocked           |  Hall 1 Crew Dining · Confirmed    |
+-----------------------------------------------------------------------+
| UPCOMING ACTIONS & EVENTS                                             |
| * Volunteer Welcome Evening — Tonight 19:00  [Registered · View QR]   |
| * Ask Volunteer AI: "Where is Info Point 2?" [Open Assistant ->]      |
+-----------------------------------------------------------------------+
```

- **Key States:**
  - *If Onboarding < 100%:* Prominent amber progress card replaces "Shift booking unlocked" with `Complete 2 remaining tasks to unlock shift booking ->`.
  - *If No Meal Reserved on Shift Day:* Action prompt `You have a 09:00–12:00 shift — Reserve a shift-safe lunch slot ->`.

---

### 4.3 Volunteer Onboarding Checklist (`/volunteer/onboarding`)

- **Layout (`[P0]`):** Progress bar (`4 / 5 tasks · 80%`) + ordered checklist cards grouped into **Required Core Policies** and **Team Orientation (Production)**.
- **Document Drawer:** Clicking a policy task opens a clean Markdown reader showing `Document Title`, `Version v2.1`, `Effective Date`, and a sticky footer `I have read and acknowledge v2.1`.
- **Gate Feedback:** Completing the final mandatory task triggers an instant confirmation banner (`Onboarding Complete — You can now book eligible shifts`) and refreshes user eligibility state.

---

### 4.4 Shift Browser & Personal Schedule (`/volunteer/shifts`)

- **Layout (`[P0]`):** Dual-tab view (`My Schedule` | `Browse Open Shifts`).
- **Filters:** Date pills, Team selector (scoped to eligible teams), Area filter, and `Hide ineligible / overlapping` toggle.
- **Card Rules:**
  - Each open shift displays time (`09:00–12:00`), location, Lead name, capacity bar (`6 / 8`), and eligibility badge.
  - **Blocked State:** If onboarding is incomplete or shift overlaps an existing booking (+30 min rest rule), the `Book Shift` button is disabled with a clear inline explanation (`Overlaps with Information Desk 09:00–12:00`).
  - **Cancel Policy:** Booked shifts show cancellation cutoff timestamp (`Free cancel until Wed 09:00`); inside cutoff, button directs volunteer to contact their Lead (or `[P1]` `Request Swap`).

---

### 4.5 Shift-Aware Meal Booking Screen (`/volunteer/meals`)

Core functional differentiator visually explaining **why** certain meal slots are safe or blocked.

```text
+-----------------------------------------------------------------------+
| MEAL RESERVATIONS · Thu 18 Nov (Main Event Day 1)                     |
| Entitlement: 1 Lunch [0/1 used] · 1 Dinner [0/1 used]                 |
| [Lunch Slots]   [Dinner Slots]                [My Dietary Prefs (PII)]|
+-----------------------------------------------------------------------+
| Active Shift Context: Information Desk (09:00–12:00) · Min Coverage 4 |
+-----------------------------------------------------------------------+
| 11:00–11:30 · Crew Bistro A   [14 / 20 left]  [SAFE]         [Book]   |
|   -> Leaves 5/8 active at Information Desk (Min required: 4)          |
|                                                                       |
| 11:30–12:00 · Crew Bistro A   [ 9 / 25 left]  [BLOCKED: COVERAGE]     |
|   -> 4 teammates already booked 11:30; booking drops desk to 3 < 4.   |
|   -> Suggested safe slot: 12:30–13:00 (after your shift ends)         |
|                                                                       |
| 12:30–13:00 · Crew Bistro A   [18 / 25 left]  [SAFE · RECOMMENDED]    |
|   -> Starts after your 09:00–12:00 shift ends.               [Book]   |
+-----------------------------------------------------------------------+
```

- **Dietary Privacy UX:** Dietary preferences open in a private modal (`Only visible to you and authorized Catering Staff; never shown to Volunteer Leads`).
- **409 Race Conflict Recovery:** If the last safe coverage slot is claimed milliseconds before submission, the toast/banner displays the server-returned `alternatives[]` with 1-click `Book 12:30–13:00 instead`.

---

### 4.6 Volunteer Lead Dashboard & QR Check-In (`/lead`, `/lead/attendance`)

Built for a Volunteer Lead managing ~5–10 volunteers on-site (`[P0]`):

- **Top KPI Strip:** `Assigned Volunteers (8)` | `Today's Coverage (92%)` | `Checked In (6 / 8)` | `Incomplete Onboarding (1)` | `Open Issues (1)`.
- **Active Shifts Roster & Check-In Console (`/lead/attendance`):**
  - **Mode A — QR Camera Scanner:** Uses device camera to read volunteer's opaque signed QR token, calls `POST /api/v1/attendance/checkin`, and flashes emerald `CHECKED IN: Emma Virtanen · Information Desk (08:54)` with haptic/visual confirmation. Expired/invalid tokens show `QR expired — ask volunteer to tap Refresh QR`.
  - **Mode B — Searchable Area Roster:** Fallback 1-tap `Check In`, `Mark No-Show`, or `Excused` buttons scoped strictly to the Lead's operational area.
- **Meal Coordination Tab (`/lead/meals`):** Shows **only** which team members have a meal slot, conflict alerts, and unassigned meals — **zero individual dietary restrictions**.
- **Team Actions:** `[P0]` Report operational issue, send team/shift announcement; `[P1]` approve/reject shift swap requests, reassign volunteers with reason modal.

---

### 4.7 Staff Operations Command Center (`/staff`)

Cross-team command view (`[P0]`):
- **Filters:** Event Day, Team (`All 10` or specific team), Operational Area.
- **Widgets:**
  1. **Cross-Team Coverage Matrix:** Heatmap/list highlighting understaffed shifts (e.g., `Floor Assistance 15:00–18:00 · 3/8`).
  2. **Application & Onboarding Funnel:** `Submitted -> Under Review -> Accepted -> Onboarded %`.
  3. **Meal Demand & Catering Summary:** Reservations per 30-min period + aggregated dietary totals (`Vegan: 42`, `Gluten-Free: 19`) + `[P1]` CSV Catering Export.
  4. **Unresolved Issues & Escalations:** Severity-sorted queue.
  5. **Scoped Broadcast Composer:** Select channel (`GLOBAL`, `TEAM`, `LEAD`, `SHIFT`, `EVENT`, `EMERGENCY`), priority, and `Require Read Acknowledgement`.

---

### 4.8 Role-Aware AI Assistant (`/volunteer/assistant`, `/lead/assistant`, `/attendee/assistant`)

- **Header Boundary Pill:** Explicitly tells the user their active retrieval scope (`Volunteer Scope: Production · Personal Data + Approved Handbook` vs `Public Attendee Scope: Public Event Info Only`).
- **Grounded Citation Pills:** Policy answers render expandable source chips (`Volunteer Handbook v2.1 · Sec 4.2` or `Production Desk Guide v1.4`).
- **Tool Execution Trace & Confirmation Card:**
  - Read steps appear subtly inline (`Checked your shifts -> Checked safe lunch slots`).
  - Before any write mutation (`book_meal_slot`, `book_volunteer_shift`, `register_for_volunteer_event`), the assistant renders a `ConfirmationActionSheet` card with `Cancel` / `Confirm Reservation`. Nothing mutates until clicked.

---

### 4.9 Attendee Portal & MCP Connection Guide (`/attendee`, `/attendee/connect-ai`)

- Lightweight complementary view showcasing:
  - Public event/speaker/company search, venue accessibility info, and demo My Schedule / Meetings.
  - **`Connect Claude / ChatGPT` Page:** Displays the remote MCP endpoint (`https://<host>/mcp`), OAuth 2.1 setup steps, list of public vs authenticated tools, and copyable example prompts for Demo Scenario B.

---

## 5. MCP Apps Interactive UI Cards (`[P1]`, `@modelcontextprotocol/ext-apps`)

When a host client (ChatGPT or Claude) supports `io.modelcontextprotocol/ui`, read tools return `_meta.ui.resourceUri` pointing to self-contained `ui://` HTML bundles served by `apps/mcp-server` communicating via `postMessage` JSON-RPC:

| Resource URI | Triggering Tool | Interactive Card Behavior | Plain-Text Fallback (Non-UI Hosts) |
| :--- | :--- | :--- | :--- |
| `ui://slush/schedule` | `get_my_shifts`, `get_my_meals` | Unified day timeline showing shifts + confirmed meals side-by-side with venue zone badges | Markdown schedule table with ISO + local Helsinki times |
| `ui://slush/shift-picker` | `get_available_shifts` | Filterable shift cards with capacity bars; clicking `Select` triggers confirmed `book_volunteer_shift` call | Numbered list of eligible shifts with capacity & location |
| `ui://slush/meal-picker` | `get_available_meal_slots` | Lunch/Dinner slot cards showing `[SAFE]` vs `[BLOCKED: Coverage]` badges; clicking `Reserve` prompts confirmation and calls `book_meal_slot` | Categorized list separating Safe Slots from Coverage-Blocked Slots with explanation |

---

## 6. Accessibility, PWA & Responsive Guardrails

1. **WCAG 2.1 AA Contrast:** All text/badge pairs maintain $\ge 4.5:1$ contrast on `#090D16` and `#111827` surfaces.
2. **Keyboard & Screen Reader Parity:** Every modal, confirmation drawer, and tab bar uses Radix/shadcn accessible primitives (`aria-live="polite"` on QR scan and booking results).
3. **PWA Caching Safety:** Service worker caches static shell assets and public venue map/FAQs only; transactional capacity (`shifts/available`, `meals/available`) and `checkin-qr` tokens are **always** `network-only` so users never attempt bookings against stale cached capacities.
4. **Data Privacy Indicators:** Restricted fields (dietary prefs, emergency contacts) carry explicit visual scope labels (`Private to Catering & You`) so volunteers and leads understand visibility boundaries.
