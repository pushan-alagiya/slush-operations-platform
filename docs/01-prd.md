# Slush Operations & Intelligence Platform — Product Requirements Document (PRD)

**Document ID:** `SLUSH-PRD-001`  
**Version:** `1.0.0`  
**Status:** Approved Baseline for Implementation  
**Last Updated:** `2026-12-16`  
**Scope Strategy:** Full **P0 + P1** product design; **strict P0 core** targeted for the initial **10-day implementation sprint**, followed by **P1** extensions (8-week full roadmap) and **P2** production-evolution design.

---

## 1. Executive Summary & Strategic Framing

The **Slush Operations & Intelligence Platform** is an integrated, AI-native event operations ecosystem connecting attendees, volunteers, volunteer leads, team leads, internal staff, and external AI assistants (Claude and ChatGPT). Rather than building three isolated demos, the platform unifies three reinforcing product areas over one source of truth:

1. **Product A — Slush MCP (`apps/mcp-server`):** A remote Model Context Protocol (MCP) server exposing public event discovery and authenticated volunteer/operations workflows over Streamable HTTP and OAuth 2.1, usable in Claude, ChatGPT, and MCP Inspector.
2. **Product B — Slush Operations Hub (`apps/web` + `apps/api`):** A role-scoped web application (PWA) and modular REST backend managing the complete volunteer lifecycle: applications, configurable onboarding, shift scheduling, QR attendance check-in, shift-aware meal reservations, volunteer community events, announcements, and operational oversight.
3. **Product C — Infrastructure, Data & AI Foundation (`apps/ai-service` + `workers/` + `infrastructure/` + `docs/`):** A PostgreSQL + `pgvector` transactional and hybrid-RAG backbone with transactional outbox processing, workload isolation, OpenTelemetry observability, k6 load testing, and a documented cloud scale-out architecture.

### 1.1 Epistemic Boundaries & Research Assumptions

Every requirement, workflow, and dataset in this portfolio explicitly maintains a three-way boundary:

| Classification | Meaning | Examples in This Platform |
| :--- | :--- | :--- |
| **Confirmed Slush Direction** | Capabilities and technologies explicitly emphasized in Slush 2027 engineering context | TypeScript, React, Node.js, PostgreSQL stack priority; AI-native tooling & MCP integration; handling high event-day concurrency (12,000+ attendees, hundreds of RPS in 2026). |
| **Existing Slush Functionality** | Publicly documented event features and volunteer structure | Organisational hierarchy (Team Leads, Volunteer Leads managing ~5–10 volunteers, Volunteers); published organisational areas (Production, Marketing, Startup, Investor, Partnership, Finance, Analytics & Research, People, Program, Media & PR); My Slush attendee app & Meeting Tool; public 2026 attendee lunch policy explicitly excluding volunteers/staff/crew/vendors. |
| **Proposed Independent Prototype** | Systems designed independently for technical demonstration using synthetic operational data | Volunteer lifecycle workflow engine, configurable team onboarding gates, shift-coverage-aware meal booking, QR check-in tokens, role-aware LangGraph RAG assistant, and OAuth-protected MCP tools. |

> [!IMPORTANT]
> We do **not** assume Slush lacks internal volunteer scheduling, catering, or operations tools. Internal Slush tools are not publicly documented. All volunteer entitlements, catering rules, shift capacities, and operational records in this prototype use **synthetic demonstration data** and configurable policies.

### 1.2 Delivery Scope & Effort Allocation

To prevent scope creep during the **10-day P0 build sprint** while keeping the **8-week P0+P1 roadmap** clear:

- **Engineering Effort Split:** 45% Volunteer & Internal Operations (`Operations Hub`), 30% MCP & AI Integrations (`Slush MCP` + `AI Service`), 25% Infrastructure, Data & Architecture.
- **Priority Tiers:**
  - **`[P0]` Core Demo (10-Day Target):** End-to-end working prototype covering auth/RBAC, volunteer lifecycle, shift scheduling with concurrency locks, QR check-in, shift-aware meal booking, volunteer events, announcements, Volunteer + Attendee AI assistants, public + volunteer MCP tools verified via MCP Inspector (and ready for Claude/ChatGPT connectors), audit logging, and local Docker Compose + initial Oracle Cloud deployment docs.
  - **`[P1]` Extended Demo (Weeks 4–8 Roadmap):** Shift swap requests & approvals, FIFO waitlist auto-promotion, Volunteer Lead & Staff AI assistants, Lead MCP tools, interactive MCP Apps UI widgets (`@modelcontextprotocol/ext-apps`), scheduled/email/push notifications via outbox workers, meal demand forecasting baseline, operational issue escalation workflows, `.ics` calendar integration, and k6 load test validation.
  - **`[P2]` Future Architecture (Documented Only):** Native mobile app (React Native / Expo), offline check-in sync, multi-event/multi-year tenancy, BigQuery warehouse ELT, automated incident correlation, and authorized integration with production Slush identity/event APIs.

---

## 2. User Roles, Personas & Access Control Model

The platform preserves Slush's published operational structure rather than inventing generic corporate HR tiers.

### 2.1 Role Definitions

| Role Key | Display Name | Organisational Scope | Core Responsibilities |
| :--- | :--- | :--- | :--- |
| `SUPER_ADMIN` | Super Admin | Global platform | Platform configuration, role assignments, policy management, OAuth client administration. |
| `SLUSH_STAFF` | Slush Staff | Cross-team / Event-wide | Manage teams, operational areas, meal periods, catering exports, global announcements, cross-team dashboards, escalations. |
| `TEAM_LEAD` | Team Lead | Assigned team(s) (e.g., Production) | Own operational concepts for a team, review/accept volunteer applications, manage onboarding templates, oversee Volunteer Leads, create shifts/events. |
| `VOLUNTEER_LEAD` | Volunteer Lead | Assigned operational area(s) (~5–10 volunteers) | Run on-site shifts, check in volunteers via QR/list, monitor team attendance and meal coordination, approve swaps (`[P1]`), send team announcements, report/escalate issues. |
| `VOLUNTEER` | Volunteer | Own profile + eligible team/shift resources | Complete application and onboarding, browse/book eligible shifts, reserve shift-safe lunch/dinner slots, RSVP to volunteer events, view announcements, query Volunteer AI/MCP. |
| `ATTENDEE` | Attendee | Public event + own attendee sandbox | Search public events, speakers, companies, venue info, FAQs; use Public Attendee AI/MCP; manage demo attendee schedule/meetings. |
| `AUDITOR` | Read-Only Auditor | Read-only scoped | Inspect immutable audit logs, consent records, and operational compliance reports without mutation capability. |

### 2.2 Scoping & Delegation Rules

1. **Team & Event Scoping:** Roles are **never** blanket global permissions except `SUPER_ADMIN` and cross-team `SLUSH_STAFF`. A user holds role assignments scoped to `(event_id, team_id?, operational_area_id?)` via `user_role_assignments`.
2. **Multi-Role Support:** A user may be a `VOLUNTEER` in one context or hold multiple scoped lead assignments across areas within an event.
3. **Temporary Delegated Access (`[P1]` schema-ready in `[P0]`):** A `TEAM_LEAD` or `SLUSH_STAFF` member may grant time-bounded delegation (`delegated_access_grants` with `starts_at`, `ends_at`, `reason`, and automatic audit trail) when an on-site Lead is unavailable.
4. **Pre-LLM & Service-Layer Enforcement:** Every authorization rule is enforced in the NestJS service layer (never only in frontend routes or UI visibility) and applied **before** documents or database rows reach the LLM or MCP formatter.

### 2.3 High-Level RBAC Capability Matrix

| Capability | Super Admin | Slush Staff | Team Lead | Volunteer Lead | Volunteer | Attendee | Auditor |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Review & Accept Volunteer Applications | Full | Full | Team-scoped | Read (assigned) | Self only | — | Read |
| Configure Onboarding Templates | Full | Full | Team-scoped | Read | Complete self | — | Read |
| Create / Edit Shifts & Capacities | Full | Full | Team-scoped | Area-scoped (if permitted) | — | — | Read |
| Book / Cancel Own Shifts | — | — | Own (if dual role) | Own (if dual role) | Self (eligible) | — | — |
| Override Shift Assignment / Capacity | Full | Full | Team-scoped | Area-scoped (audited) | — | — | Read |
| Perform Volunteer QR / List Check-In | Full | Full | Team-scoped | Area-scoped | Present own QR | — | Read |
| Configure Meal Periods & Entitlements | Full | Full | Read | Read | — | — | Read |
| Reserve Own Meal Slot | — | — | Own (if entitled) | Own (if entitled) | Self (coverage-checked) | — | — |
| Override Meal Coverage Hard Conflict | Full | Full | Team-scoped | Area-scoped (audited) | — | — | Read |
| View Individual Dietary Preferences | Full | Catering-scoped | — | — | Self only | — | — |
| View Aggregated Dietary Counts | Full | Full | Team summary | Area count only | — | — | Read |
| Publish Announcements | Global | Global / Team | Team / Event | Team / Shift | Read permitted | Public only | Read |
| Query Public Attendee AI & MCP | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Query Volunteer AI & MCP | Yes | Yes | Team-scoped | Area-scoped | Self-scoped | — | — |
| Query Lead / Staff AI & MCP (`[P1]`) | Full | Staff scope | Team scope | Area scope | — | — | — |
| View Immutable Audit Logs | Full | Operations scope | — | — | — | — | Full Read |

---

## 3. Functional Requirements

### 3.1 Product Area A: Slush Operations Hub (`apps/web` + `apps/api`)

#### FR-1: Identity, Authentication & Session Governance
- **`[P0]` FR-1.1 Multi-Client Auth:** Support web session login (short-lived JWT access token + HttpOnly rotating refresh cookie) and OAuth 2.1 Authorization Code + PKCE (`S256`) for external MCP clients.
- **`[P0]` FR-1.2 Predefined Demo Accounts:** Seed deterministic demo personas for instant evaluation:
  - `admin@demo.slush.internal` (`SUPER_ADMIN`)
  - `staff@demo.slush.internal` (`SLUSH_STAFF`)
  - `lead.prod@demo.slush.internal` (`TEAM_LEAD` — Production)
  - `vlead.info@demo.slush.internal` (`VOLUNTEER_LEAD` — Production / Info Desk)
  - `vol.prod@demo.slush.internal` (`VOLUNTEER` — Production)
  - `vol.mktg@demo.slush.internal` (`VOLUNTEER` — Marketing)
  - `attendee@demo.slush.internal` (`ATTENDEE`)
  - `auditor@demo.slush.internal` (`AUDITOR`)
- **`[P1]` FR-1.3 Temporary Delegated Access:** Time-bounded delegation grants allowing a designated lead to temporarily act on behalf of another lead for an operational area, logged in `audit_logs`.

#### FR-2: Volunteer Lifecycle — Application & Selection
- **`[P0]` FR-2.1 Privacy-Minimized Application Form:** Collect full name, email, optional phone number, country, preferred communication language, areas of interest, relevant skills/experience, preferred volunteer roles, general availability, conditional emergency contact (stored with restricted access), and explicit GDPR privacy consent (`consent_records`).
- **`[P0]` FR-2.2 Application State Machine:**
  - Allowed states: `DRAFT -> SUBMITTED -> UNDER_REVIEW -> ACCEPTED | WAITLISTED | REJECTED -> ONBOARDED`.
  - Waitlisted applications may transition back to `UNDER_REVIEW` or `ACCEPTED`.
  - Every status transition records `actor_id`, `from_status`, `to_status`, `reason`, and `timestamp` in `volunteer_application_history` and `audit_logs`.
- **`[P0]` FR-2.3 Team Assignment on Acceptance:** Accepting an application assigns the volunteer to an approved team (e.g., Production, Marketing) and emits a `VolunteerAccepted` outbox event, automatically instantiating the team's onboarding checklist.

#### FR-3: Configurable Volunteer Onboarding & Training
- **`[P0]` FR-3.1 Team-Configurable Templates:** `TEAM_LEAD` and `SLUSH_STAFF` configure onboarding templates per team/event with ordered tasks (e.g., confirm personal details, read volunteer handbook, acknowledge code of conduct, confirm event availability, complete team-specific safety/desk orientation).
- **`[P0]` FR-3.2 Versioned Document Acknowledgements:** Policy and handbook tasks link to specific `document_versions` so completions record the exact document version acknowledged.
- **`[P0]` FR-3.3 Completion Tracking & Shift Gating:** Compute real-time completion percentage per volunteer. Shifts requiring mandatory onboarding or team orientation enforce a hard server-side gate blocking shift booking until required tasks are `COMPLETED`.
- **`[P1]` FR-3.4 Automated Incomplete-Onboarding Reminders & Training Modules:** Background worker sends idempotent reminders for overdue onboarding tasks; interactive training modules track quiz/orientation completion.

#### FR-4: Teams, Operational Areas & Shift Scheduling
- **`[P0]` FR-4.1 Organisational Hierarchy:** Model 10 Slush-aligned teams (Production, Marketing, Startup, Investor, Partnership, Finance, Analytics & Research, People, Program, Media & PR), operational areas within teams (e.g., Information Desk, Badge Collection, Floor Assistance), and shifts within operational areas.
- **`[P0]` FR-4.2 Shift & Assignment Lifecycles:**
  - Shift status: `DRAFT -> PUBLISHED -> OPEN -> FULL -> IN_PROGRESS -> COMPLETED` (or `CANCELLED`).
  - Assignment status: `BOOKED -> CONFIRMED -> CHECKED_IN -> COMPLETED` (alternative outcomes: `CANCELLED`, `NO_SHOW`, `EXCUSED_ABSENCE`, `REASSIGNED`).
- **`[P0]` FR-4.3 Transactional Shift Booking Rules:** Every booking runs inside a PostgreSQL transaction using row-level locking (`SELECT ... FOR UPDATE` on the shift row) and idempotency keys, enforcing:
  1. Volunteer status is `ACCEPTED` or `ONBOARDED` and eligible for the shift's team/role.
  2. Mandatory onboarding tasks for the shift/team are complete.
  3. Target shift is `OPEN` and `booked_count < capacity`.
  4. Zero time overlap with the volunteer's existing active assignments (`BOOKED`, `CONFIRMED`, `CHECKED_IN`) plus configurable minimum rest interval (default 30 min, configurable per event/team).
- **`[P0]` FR-4.4 Cancellations & Audited Lead Overrides:** Volunteers may cancel within the configurable cancellation window (e.g., ≥ 24 hours before shift start). Leads/Staff may manually assign, reassign, or override capacity/window rules with a mandatory reason logged to `audit_logs`.
- **`[P1]` FR-4.5 Shift Waitlists & Swap Requests:** When a shift is `FULL`, volunteers can join a FIFO waitlist; transactional cancellation automatically promotes the next eligible waitlisted volunteer (`ShiftWaitlistPromoted` outbox event). Volunteers can submit swap requests (`PENDING -> APPROVED | REJECTED | CANCELLED`) requiring Volunteer Lead approval.

#### FR-5: On-Site Attendance & QR Check-In
- **`[P0]` FR-5.1 Signed Opaque QR Pass:** Volunteers view a check-in QR pass in the PWA containing a short-lived cryptographic token (`jti`, `exp`, HMAC/Ed25519 signature) — **never** embedding personal information (name, email, phone, dietary info) inside the QR payload.
- **`[P0]` FR-5.2 Lead Check-In Console:** Volunteer Leads check in assigned volunteers via webcam/mobile QR scan or searchable area roster, transitioning assignment `BOOKED | CONFIRMED -> CHECKED_IN`, recording `shift_attendance`, and emitting `ShiftCheckedIn`.
- **`[P0]` FR-5.3 Shift Completion & No-Show Marking:** Volunteer Leads mark shift completion, excused absences, or no-shows at shift end, feeding real-time coverage and attendance analytics.

#### FR-6: Shift-Aware Meal Management (Lunch & Dinner)
- **`[P0]` FR-6.1 Configurable Internal Volunteer Entitlements:** Separate volunteer meal periods (Lunch and Dinner) with configurable daily limits (e.g., max 1 lunch + 1 dinner per scheduled event day), booking deadlines, and cancellation windows — explicitly decoupled from public attendee food rules.
- **`[P0]` FR-6.2 Capacity-Safe Meal Reservation:** Atomic row-locked reservation on `meal_periods` (e.g., 30-minute slots across configured venue dining locations) with idempotency keys.
- **`[P0]` FR-6.3 Operational Shift-Coverage Guard (Core Differentiator):**
  Before confirming a meal reservation for window $t = [t_{\text{start}}, t_{\text{end}}]$, the Meal module calls the Scheduling module to evaluate every operational post where the volunteer has an active overlapping shift:
  $$\text{AvailableForMeal}(t) = \text{ShiftActive}(t) \land \text{CoverageAfterMeal}(t) \ge C_{\min}$$
  where $C_{\min}$ (`operational_areas.min_coverage`) is the minimum number of volunteers that must remain on-site at that post during window $t$.
  - **Hard Conflict Policy (Default):** If confirming the meal drops active post coverage below $C_{\min}$, block the reservation and return structured conflict details plus nearest safe alternative slots.
  - **Audited Lead Override:** An authorized Volunteer Lead, Team Lead, or Staff member may override a meal conflict with a logged reason (`audit_logs`).
- **`[P0]` FR-6.4 Dietary Privacy Separation:** Dietary preferences are stored in an isolated `dietary_preferences` table. Volunteer Leads see only meal booking status and aggregated counts; detailed individual dietary records are restricted to the volunteer and authorized Catering/Staff roles.
- **`[P1]` FR-6.5 Meal Check-In, Forecasting & Catering Export:** QR/list check-in at meal locations, unused reservation tracking, rules-based demand forecast vs actuals, and CSV catering summary exports.

#### FR-7: Volunteer Events & Community Activities
- **`[P0]` FR-7.1 Unified Event Engine:** Reusable booking system for onboarding evenings, team trainings, team dinners, pre-event prep days, and post-event celebrations.
- **`[P0]` FR-7.2 Eligibility Filtering & Registration:** Events support role/team eligibility rules (`event_eligibility`), capacities, registration deadlines, and QR check-in. Only eligible users view and register for restricted team events.
- **`[P1]` FR-7.3 Waitlists, Group RSVP & Calendar Sync:** FIFO event waitlists, optional lead group registrations, and downloadable `.ics` calendar feeds.

#### FR-8: Communications & Scoped Announcements
- **`[P0]` FR-8.1 Channel Scoping:** Support 6 target channels: `GLOBAL` (all volunteers), `TEAM`, `LEAD` (Volunteer Leads & Team Leads), `SHIFT` (assigned shift holders), `EVENT` (registered participants), and `EMERGENCY` (high-priority operational notices).
- **`[P0]` FR-8.2 Priority, Acknowledgements & History:** Support priority levels (`NORMAL`, `HIGH`, `URGENT`), read acknowledgements (`READ_REQUIRED` vs `INFO`), expiry timestamps, and searchable history.
- **`[P1]` FR-8.3 Scheduled & Multi-Channel Dispatch:** Scheduled publish timestamps and transactional outbox delivery to email and browser push notifications.

#### FR-9: Operational Issues & Escalations
- **`[P0]` FR-9.1 Basic Issue Reporting:** Volunteer Leads and Staff can log operational issues linked to an operational area or shift (category, severity, description, status `OPEN -> ACKNOWLEDGED -> RESOLVED`).
- **`[P1]` FR-9.2 Escalation Workflows & SLA Tracking:** Escalate unresolved issues from Volunteer Lead to Team Lead or Slush Staff with resolution-time analytics.

---

### 3.2 Product Area B: AI Assistant & Knowledge Base (`apps/ai-service`)

#### FR-10: One Orchestrator, Role-Aware Profiles
- **`[P0]` FR-10.1 Central LangGraph Orchestrator:** A single Python + LangGraph service supporting distinct permission-scoped profiles rather than separate ungrounded models:
  - **`[P0]` Attendee Profile:** Grounded strictly in public event knowledge (venue, programme, accessibility, FAQs, public companies/speakers). Never accesses volunteer or internal records.
  - **`[P0]` Volunteer Profile:** Authenticated retrieval of the volunteer's own onboarding status, shifts, lead contact, meal reservations, volunteer events, and permitted team/safety knowledge.
  - **`[P1]` Volunteer Lead Profile:** Area roster attendance, unfilled slots, incomplete onboarding list, pending swap requests, and team announcement drafting (always requiring explicit Lead confirmation before sending).
  - **`[P1]` Staff Profile:** Cross-team coverage summaries, meal reservation totals, training completion metrics, and unresolved escalations grounded in live Operations API queries.
- **`[P0]` FR-10.2 Hybrid Retrieval & Pre-LLM Access Filtering:**
  PostgreSQL `tsvector` full-text search + `pgvector` HNSW semantic search combined via Reciprocal Rank Fusion (RRF), strictly filtering `documents` and `document_chunks` by `(visibility, team_id, operational_area_id, effective_from, effective_until)` **before** prompt assembly.
- **`[P0]` FR-10.3 Grounded Citations & Safe Escalation:** Every policy/knowledge answer cites `(document_title, version, section)`. When information is missing or unauthorized, the assistant refuses access cleanly and provides the relevant human contact (e.g., Volunteer Lead or `volunteers@slush.org` demo contact).
- **`[P0]` FR-10.4 Confirmed Actions Only:** Any AI-initiated state mutation (booking a shift, reserving a meal, registering for an event) pauses for explicit user confirmation showing target resource, timestamp, and policy impact, and passes an `Idempotency-Key` to the NestJS API.

---

### 3.3 Product Area C: Slush Remote MCP Server (`apps/mcp-server`)

#### FR-11: Streamable HTTP + OAuth 2.1 MCP Integration
- **`[P0]` FR-11.1 Protocol & Transport:** Built with `@modelcontextprotocol/server` (TypeScript SDK v2) exposing `/mcp` over **Streamable HTTP** and `/.well-known/oauth-protected-resource` (`RFC 9728`) with OAuth 2.1 Bearer token validation (`RFC 8707` audience/resource binding, PKCE, and scope enforcement).
- **`[P0]` FR-11.2 Service-Boundary Rule:** The MCP server has **zero database credentials** and calls the NestJS Operations Hub API using the authenticated user's scoped bearer token.
- **`[P0]` FR-11.3 P0 Tool Catalogue:**
  - **Public Event Tools (`slush:public`):** `search_events`, `get_event_details`, `search_speakers`, `search_companies`, `search_venue_information`, `search_event_faq`.
  - **Attendee Tools (`slush:attendee`):** `get_my_agenda`, `search_my_meetings`, `suggest_agenda`, `find_meeting_slots`, `request_meeting` (write, requires confirmation + idempotency).
  - **Volunteer Read Tools (`slush:volunteer:read`):** `get_my_volunteer_profile`, `get_my_shifts`, `get_available_shifts`, `get_my_meals`, `get_available_meal_slots`, `get_my_volunteer_events`, `get_team_information`, `search_volunteer_knowledge`.
  - **Volunteer Write Tools (`slush:volunteer:write`):** `book_volunteer_shift`, `cancel_volunteer_shift`, `book_meal_slot`, `register_for_volunteer_event` (all require explicit confirmation + `idempotency_key` + server-side conflict/capacity validation).
- **`[P1]` FR-11.4 Lead Tools & MCP Apps Interactive UI:**
  - **Volunteer Lead Tools (`slush:lead:read` / `slush:lead:write`):** `get_team_roster`, `get_shift_coverage`, `get_team_attendance`, `get_pending_swap_requests`, `approve_shift_swap`, `create_team_announcement`, `report_operational_issue`. Staff tools stay segregated outside the public MCP server boundary.
  - **MCP Apps UI (`@modelcontextprotocol/ext-apps`):** Attach `_meta.ui.resourceUri` (`ui://slush/...`) interactive widgets for shift selection, meal coverage slot cards, and personal schedule views in ChatGPT and Claude, while keeping structured JSON + plain-text outputs complete for non-UI clients.

---

### 3.4 Audit, Governance & Analytics

- **`[P0]` FR-12.1 Immutable Audit Trail:** Every state transition, booking, cancellation, override, role grant, announcement publish, and AI/MCP write tool execution logs an immutable row in `audit_logs` (`correlation_id`, `actor_id`, `channel` [`WEB` | `MCP` | `AI` | `WORKER`], `action`, `resource_type`, `resource_id`, `before_state`, `after_state`, `reason`).
- **`[P0]` FR-12.2 Operations Overview Metrics:** Live SQL aggregations for acceptance rate, onboarding completion %, shift coverage %, check-in attendance rate, meal slot utilization, and active issues.
- **`[P1]` FR-12.3 Outbox-Driven Analytics & GDPR Retention:** Worker populates `analytics_daily_snapshots`; configurable retention/anonymization jobs enforce `data_retention_records`.

---

## 4. Non-Functional Requirements (NFRs)

| Category | Requirement | Target / Verification Standard |
| :--- | :--- | :--- |
| **Correctness & Concurrency** | Zero double-bookings, zero shift overlaps, zero over-capacity shift/meal reservations, zero coverage-breaching meal bookings | Verified by concurrent integration tests (100 simultaneous booking requests via k6/Vitest -> max capacity never exceeded; duplicate `Idempotency-Key` returns identical result). |
| **Authorization & Privacy** | Strict cross-team isolation and pre-LLM ACL enforcement | Adversarial test suite proves Marketing Volunteer cannot retrieve Production-only shifts, roster PII, dietary details, or Production docs via REST, AI Chat, or MCP. |
| **Workload Isolation** | AI spikes must never starve critical event-day transactions | Priority Tiering: **Tier 1 (Critical):** Check-in, Shift/Meal transactions, Incidents; **Tier 2 (Standard):** Schedules, Dashboards, Announcements; **Tier 3 (Best-Effort):** AI RAG, Analytics. Dedicated worker pools, rate limits, and timeouts on AI calls. |
| **Performance (Prototype vs Scale)** | Predictable sub-second transactional APIs on local/Oracle ARM64 (`2 OCPUs / 12 GB RAM`) | P95 < 150 ms for transactional booking/check-in on demo dataset; P95 < 2.5 s for AI RAG responses. Production architecture documented for 12,000+ attendees & hundreds of RPS. |
| **Observability** | End-to-end request correlation | W3C `traceparent` + `x-correlation-id` logged across Next.js, NestJS, MCP Server, Python AI, and Workers; Prometheus metrics + Grafana dashboards; zero tokens/PII in logs. |
| **GDPR & Data Minimization** | Purpose-limited data collection and safe QR payloads | QR tokens contain only signed opaque `jti` + expiry; explicit `consent_records` on signup; dietary info hidden from Volunteer Leads. |

---

## 5. Synthetic Dataset & Deterministic Seed Specification

All data is deterministic (seeded via idempotent seed script) so demonstrations can be reset identically at any time. **These volumes represent synthetic prototype test data, not estimates of Slush's real staffing.**

| Entity | Seed Volume | Notes |
| :--- | :---: | :--- |
| Teams | 10 | Based on Slush's published team areas (Production, Marketing, Startup, Investor, Partnership, Finance, Analytics & Research, People, Program, Media & PR) |
| Operational Areas | 25 | E.g., Information Desk ($C_{\min} = 4$), Badge Collection ($C_{\min} = 3$), Stage Assistance, Startup Check-In |
| Team Leads | 10 | 1 per team |
| Volunteer Leads | 30 | ~3 per team across operational areas |
| Volunteers | 300 | Mix of `ONBOARDED`, `ACCEPTED`, `UNDER_REVIEW`, `SUBMITTED`, `WAITLISTED` |
| Shifts | 150 | Distributed across Pre-Event Day, Event Day 1, Event Day 2, Post-Event |
| Shift Assignments | 600 | Realistic coverage gaps intentionally seeded (e.g., 3/8 Floor Assistance, 8/8 Information Desk) |
| Meal Periods | 30 | Lunch (11:00–13:00) & Dinner (17:00–19:00) in 30-min slots across 2–3 dining areas |
| Meal Reservations | 400 | Includes near-capacity slots and active shift coverage test cases |
| Volunteer Events | 12 | Welcome evening, team trainings (team-restricted), team dinners, afterparty |
| Event Registrations | 250 | Across open and team-restricted events |
| Knowledge Documents | 40 | Public FAQs, Volunteer Handbook, Production/Marketing team manuals, Safety & Escalation docs |
| Announcements | 50 | Across Global, Team, Lead, Shift, Event, and Emergency channels |

---

## 6. Roadmap: 10-Day P0 Core Sprint vs 8-Week Full Build

### 6.1 10-Day P0 Implementation Sprint (Immediate Build Target)

| Days | Milestone | Concrete Deliverables |
| :---: | :--- | :--- |
| **Days 1–2** | Monorepo, DB & Auth Foundation | `pnpm` + Turborepo setup, Docker Compose (`postgres+pgvector`, `api`, `web`, `mcp-server`, `ai-service`), P0 Prisma/SQL migrations, deterministic seed (300 volunteers), JWT + RBAC + OAuth 2.1 + Audit/Idempotency middleware. |
| **Days 3–4** | Volunteer Lifecycle & Onboarding | Application wizard & review transitions, Team Lead acceptance flow, configurable team onboarding checklist + versioned doc acknowledgements + shift-booking gate. |
| **Days 5–6** | Scheduling, QR Check-In & Meal Engine | Transactional shift booking/cancellation, overlap + rest-interval validation, signed opaque QR check-in, Lunch/Dinner reservation with hard $C_{\min}$ shift-coverage validation + Lead override, dietary privacy isolation. |
| **Day 7** | Events, Announcements & Dashboards | Volunteer event engine with eligibility filtering, scoped announcements + acknowledgements, Volunteer Home, Volunteer Lead Dashboard, Staff Command Overview. |
| **Day 8** | Role-Aware AI Service (`Python/LangGraph`) | Ingestion + chunking + `pgvector`/FTS RRF retrieval with pre-LLM ACL filter, Attendee + Volunteer profiles, citation formatting, explicit write-confirmation flow. |
| **Day 9** | Slush Remote MCP Server (`TS SDK v2`) | Streamable HTTP `/mcp` + `/.well-known/oauth-protected-resource`, Public + Attendee + Volunteer read/write tools proxying NestJS API, verified via MCP Inspector (plus Claude/ChatGPT setup guide). |
| **Day 10** | Integration Tests, Observability & Demo Polish | Concurrency race tests (shifts & meals), cross-team ACL security tests, OpenTelemetry correlation IDs, Prometheus `/metrics`, end-to-end verification of Demo Scenarios A, B, and C. |

### 6.2 Extended 8-Week Roadmap (`P1` Expansion)
- **Weeks 4–5 (`P1` Ops):** Shift swaps, FIFO waitlists with auto-promotion, outbox email/push reminders, `.ics` export, issue escalations, meal demand forecasting & CSV catering exports.
- **Week 6 (`P1` AI & MCP):** Lead & Staff AI/MCP tools, `@modelcontextprotocol/ext-apps` interactive UI cards for ChatGPT & Claude, RAG retrieval evaluation harness.
- **Weeks 7–8 (`P1` Infra & Hardening):** Oracle Cloud ARM64 deployment (`Nginx` + TLS), full k6 concurrency benchmarks, backup/restore verification drill, complete portfolio walkthrough.

---

## 7. End-to-End Acceptance Criteria (Demo Scenarios)

| Scenario | Verified Flow | Pass Condition |
| :--- | :--- | :--- |
| **A — Volunteer End-to-End Lifecycle** | Apply (`SUBMITTED`) -> Team Lead accepts (`ACCEPTED`, assigns Production) -> Onboarding checklist completes (`ONBOARDED`) -> Book Information Desk shift -> Reserve Lunch slot (safe window succeeds; coverage-violating window blocks with alternatives) -> RSVP to Production Training -> Acknowledge Emergency Announcement -> Volunteer Lead scans QR check-in -> Attendance updates Staff dashboard. | Zero unauthorized state transitions; shift gate blocks before onboarding; coverage-violating lunch slot is rejected unless Lead overrides with audit entry; QR payload contains zero PII. |
| **B — External AI Assistant via MCP** | Connect via MCP Inspector (and Claude/ChatGPT remote connector) -> Authenticate via OAuth 2.1 as `vol.prod` -> Prompt: *"Check my volunteer profile, show my shifts for tomorrow, and find an available lunch slot that doesn't conflict with my assignments"* -> Assistant calls `get_my_volunteer_profile`, `get_my_shifts`, `get_available_meal_slots` -> Presents safe options -> User selects slot -> Assistant asks confirmation -> Calls `book_meal_slot` with `idempotency_key` -> Booking appears in Operations Hub UI. | Booking created once; retrying same `idempotency_key` returns original confirmation; asking as `attendee` or `vol.mktg` for `vol.prod` schedule or Production docs is rejected. |
| **C — Event Operations Command** | Staff opens Operations Overview -> Spots understaffed Floor Assistance shift (3/8) -> Reviews Lunch slot demand & aggregated dietary counts (without unauthorized PII leakage) -> Views open area issue -> Publishes scoped announcement to Production team -> All actions appear in immutable `audit_logs`. | Cross-team metrics match PostgreSQL ground truth; Volunteer Lead sees only assigned area's operational view and zero individual dietary restrictions. |
