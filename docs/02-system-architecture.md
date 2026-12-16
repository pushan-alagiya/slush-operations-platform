# Slush Operations & Intelligence Platform — System Architecture Document

**Document ID:** `SLUSH-ARCH-002`  
**Version:** `1.0.0`  
**Status:** Approved Baseline for Implementation  
**Last Updated:** `2026-12-16`  
**Parent Document:** [01-prd.md](file:///home/pushan/Projects/slush/docs/01-prd.md)

---

## 1. Architectural Principles & Decision Records (ADRs)

### 1.1 Core Architectural Invariants
1. **Single Source of Truth:** All operational mutations, capacity invariants, RBAC checks, idempotency enforcement, and audit records reside inside `apps/api` (NestJS modular monolith) backed by PostgreSQL.
2. **Zero Direct Database Access from MCP or AI:** Neither `apps/mcp-server` nor `apps/ai-service` connects directly to operational tables to mutate state or bypass authorization. Both call `apps/api` over authenticated internal/external HTTP with the caller's scoped credentials.
3. **Workload Isolation:** Critical event-day transactions (check-in, shift booking, meal booking, incident creation) operate in Tier 1 pools isolated from Tier 3 best-effort AI/RAG workloads so an AI traffic surge never degrades live venue operations.
4. **Protocol-First MCP Design:** MCP tools return clean, schema-validated JSON and human-readable text for all clients first, layering `@modelcontextprotocol/ext-apps` (`ui://`) interactive cards for ChatGPT/Claude without breaking headless clients.

### 1.2 Architecture Decision Records

| ADR | Decision | Rationale | Trade-off & Evolution |
| :--- | :--- | :--- | :--- |
| **ADR-001** | **NestJS Modular Monolith** for `apps/api` + separate `apps/mcp-server` & `apps/ai-service` | Keeps TypeScript alignment with Slush stack; enforces strict module interfaces without microservice network overhead during a 10-day sprint. | Modules can be extracted into standalone services later because cross-module access happens exclusively through NestJS service providers, never cross-table SQL joins. |
| **ADR-002** | **PostgreSQL 16 + `pgvector`** as unified transactional, FTS, vector, and outbox store | Eliminates separate search/vector/broker clusters in prototype and Oracle Free Tier deployment; provides ACID guarantees for booking + outbox atomicity. | Production scale-out adds read replicas for analytics/RAG queries and PgBouncer transaction pooling. |
| **ADR-003** | **Transactional Outbox + Worker (`workers/`)** instead of Day-1 Kafka | Guarantees zero lost notifications or analytics events on commit without operating Zookeeper/Kafka on a 12 GB VM. | Outbox publisher can emit directly to managed Kafka / Google Pub/Sub in production with no domain service changes. |
| **ADR-004** | **MCP TypeScript SDK v2 (`@modelcontextprotocol/server`)** over Streamable HTTP + OAuth 2.1 | Matches current MCP specification (`RFC 9728`, `RFC 8707`, PKCE `S256`) required by remote Claude and ChatGPT connectors. | Requires HTTPS on port 443 and public OAuth metadata endpoints when exposed beyond local MCP Inspector. |
| **ADR-005** | **Python + LangGraph (`apps/ai-service`)** for orchestrator & evaluation | Purpose-built stateful tool routing, explicit confirmation interrupts, RRF hybrid retrieval, and evaluation harnesses. | Adds one Python runtime alongside Node.js; memory-bounded in Docker Compose and isolated by circuit breakers. |

---

## 2. C4 Architecture Diagrams

### 2.1 Level 1 — System Context Diagram

```mermaid
flowchart TB
    attendee["Attendee\n(Public Info, Agenda, AI)"]
    volunteer["Volunteer\n(Onboarding, Shifts, Meals, Events)"]
    vlead["Volunteer Lead\n(Area Check-in, Team Roster, Issues)"]
    tlead["Team Lead & Slush Staff\n(Applications, Coverage, Catering, Audit)"]
    auditor["Read-Only Auditor\n(Compliance & Audit Logs)"]

    claude["Claude Remote MCP Client\n(Anthropic Hosted)"]
    chatgpt["ChatGPT Connector / Apps\n(OpenAI Hosted)"]

    platform["Slush Operations & Intelligence Platform\n(Operations Hub + Remote MCP + AI Orchestrator)"]
    notif["External Notification Gateways\n(SMTP Email / Web Push)"]
    llm["External LLM & Embedding Providers\n(Minimal Context Only)"]

    attendee -->|"HTTPS Browser / PWA"| platform
    volunteer -->|"HTTPS Browser / PWA"| platform
    vlead -->|"HTTPS Mobile / Tablet PWA"| platform
    tlead -->|"HTTPS Operations Hub"| platform
    auditor -->|"HTTPS Read-Only Views"| platform

    attendee -->|"Natural Language"| claude
    volunteer -->|"Natural Language"| claude
    attendee -->|"Natural Language"| chatgpt
    volunteer -->|"Natural Language"| chatgpt

    claude -->|"Streamable HTTP + OAuth 2.1"| platform
    chatgpt -->|"Streamable HTTP + OAuth 2.1 + MCP Apps UI"| platform

    platform -->|"Async Notifications"| notif
    platform -->|"Redacted RAG Context + Prompts"| llm
```

### 2.2 Level 2 — Container Diagram

```mermaid
flowchart LR
    subgraph Clients["External Clients"]
        browser["Web / PWA Users"]
        aiClients["Claude / ChatGPT / MCP Inspector"]
    end

    subgraph Edge["Edge Layer"]
        nginx["Nginx Reverse Proxy\n(TLS Termination, Rate Limits, Routing)"]
    end

    subgraph AppTier["Application Containers"]
        web["apps/web\nNext.js 15 App Router PWA\n(TypeScript, Tailwind, shadcn/ui)"]
        mcp["apps/mcp-server\nRemote MCP Server\n(TS SDK v2, Streamable HTTP, MCP Apps)"]
        api["apps/api\nOperations Hub API\n(NestJS Modular Monolith, OAuth 2.1)"]
        ai["apps/ai-service\nAI Orchestrator\n(Python, FastAPI, LangGraph)"]
        worker["workers/\nBackground Worker\n(Outbox, Notifications, Ingestion, Analytics)"]
    end

    subgraph DataTier["Data & Telemetry"]
        pg[("PostgreSQL 16 + pgvector\n(ACID Ops, FTS, Vector, Outbox, Audit)")]
        redis[("Redis\n(Prod Rate Limits & Hot Cache)")]
        otel["Observability Stack\n(OpenTelemetry, Prometheus, Grafana)"]
    end

    browser -->|"HTTPS :443"| nginx
    aiClients -->|"HTTPS :443 /mcp & /.well-known/*"| nginx

    nginx -->|"/ (Web Routes)"| web
    nginx -->|"/api/v1/* & /oauth/*"| api
    nginx -->|"/mcp & /.well-known/oauth-protected-resource"| mcp

    web -->|"REST JSON + Cookies/JWT"| api
    mcp -->|"REST JSON + Scoped Bearer Token"| api
    api -->|"Internal HTTP (AI Gateway)"| ai
    ai -->|"Scoped User Token REST Calls"| api
    ai -->|"Read-Only Pre-Filtered RAG Queries"| pg

    api -->|"Read / Write Transactions + Outbox"| pg
    worker -->|"FOR UPDATE SKIP LOCKED Poll"| pg
    api -.->|"Optional Prod Cache / Locks"| redis
    mcp -.->|"Rate Limit / Session Cache"| redis

    api -->|"OTLP / /metrics"| otel
    mcp -->|"OTLP / /metrics"| otel
    ai -->|"OTLP / /metrics"| otel
    worker -->|"OTLP / /metrics"| otel
```

### 2.3 Level 3 — NestJS Backend Component Diagram (`apps/api`)

```mermaid
flowchart TD
    gw["HTTP Controllers + Auth/RBAC Guards + Idempotency Interceptor"]

    identity["Identity Module\n(JWT, OAuth 2.1 AS, RBAC, Delegation)"]
    org["Organisation Module\n(Events, Teams, Areas, Leads)"]
    volunteer["Volunteer Module\n(Applications, Profiles, Onboarding, Training)"]
    scheduling["Scheduling Module\n(Shifts, Bookings, Swaps, Check-In, Coverage Query)"]
    meals["Meals Module\n(Periods, Entitlements, Coverage-Checked Reservations)"]
    events["Events Module\n(Volunteer Events, Eligibility, Waitlists, Attendance)"]
    comms["Communication Module\n(Scoped Announcements, Acknowledgements, Notifications)"]
    knowledge["Knowledge Module\n(Documents, Versions, Chunk Trigger, ACL Metadata)"]
    ops["Operations Module\n(Operational Issues & Escalations)"]
    aigw["AI Gateway Module\n(Rate Limits, Circuit Breaker, AI Service Proxy)"]
    audit["Audit Module\n(Immutable Audit Writer & Query)"]
    analytics["Analytics Module\n(Live Aggregations & Snapshot Queries)"]

    gw --> identity
    gw --> org
    gw --> volunteer
    gw --> scheduling
    gw --> meals
    gw --> events
    gw --> comms
    gw --> knowledge
    gw --> ops
    gw --> aigw
    gw --> analytics

    volunteer -->|"Check Team Exists"| org
    scheduling -->|"Check Onboarding Gate"| volunteer
    scheduling -->|"Verify Lead Scope"| org
    meals -->|"Check Active Shift & Coverage >= C_min"| scheduling
    events -->|"Check Team/Role Eligibility"| org
    aigw -->|"Enforce Quota & Delegate"| identity

    volunteer --> audit
    scheduling --> audit
    meals --> audit
    events --> audit
    comms --> audit
    ops --> audit
    identity --> audit
```

---

## 3. Monorepo Structure (`pnpm` + Turborepo)

```text
slush-platform/
├── apps/
│   ├── web/                      # Next.js App Router PWA ((attendee), (volunteer), (lead), (staff), (auth))
│   ├── api/                      # NestJS 12-module Operations Hub API + OAuth 2.1 endpoints
│   ├── mcp-server/               # TypeScript SDK v2 Streamable HTTP MCP server + MCP Apps UI resources
│   └── ai-service/               # Python FastAPI + LangGraph orchestrator + hybrid RAG + eval scripts
├── packages/
│   ├── database/                 # SQL migrations, Drizzle/Prisma schema, deterministic seed scripts
│   ├── shared-types/             # Shared DTOs, enums, status state machines, problem+json error types
│   ├── api-client/               # Typed REST client used by apps/web and apps/mcp-server
│   ├── validation/               # Zod schemas shared across frontend forms, API DTOs, and MCP tools
│   ├── permissions/              # Declarative RBAC capability & scope evaluation helpers
│   └── ui/                       # Shared dark-first shadcn/ui design system & domain widgets
├── workers/
│   ├── outbox/                   # Transactional outbox dispatcher (FOR UPDATE SKIP LOCKED)
│   ├── notifications/            # Email / web push / in-app delivery adapters (idempotent)
│   ├── ingestion/                # Document chunking + embedding generator into document_chunks
│   └── analytics/                # Periodic rollups into analytics_daily_snapshots
├── infrastructure/
│   ├── docker/                   # Multi-stage ARM64-compatible Dockerfiles
│   ├── nginx/                    # Reverse proxy, TLS, security headers, upstream rate-limit zones
│   ├── monitoring/               # Prometheus scrape configs, Grafana JSON dashboards, OTel collector
│   ├── k6/                       # Repeatable concurrency & load test scripts
│   └── deployment/               # Oracle Cloud setup scripts, backup/restore drills
├── docs/
│   ├── 01-prd.md
│   ├── 02-system-architecture.md
│   ├── 03-database-design.md
│   └── 04-ui-ux-specification.md
├── docker-compose.yml            # Local full-stack orchestration + optional monitoring profile
└── turbo.json
```

---

## 4. NestJS Module Ownership & API Contracts

### 4.1 Module Ownership Matrix

| NestJS Module | Owned Tables | Public Service Interfaces Exported to Other Modules |
| :--- | :--- | :--- |
| `IdentityModule` | `users`, `user_profiles`, `roles`, `permissions`, `role_permissions`, `user_role_assignments`, `delegated_access_grants`, `oauth_clients`, `oauth_tokens`, `consent_records` | `AuthService`, `PermissionEvaluatorService`, `OAuthTokenService` |
| `OrganisationModule` | `events`, `teams`, `team_members`, `team_leads`, `operational_areas` | `OrganisationReadService` (membership, area ownership, $C_{\min}$ config) |
| `VolunteerModule` | `volunteer_applications`, `volunteer_application_history`, `volunteer_profiles`, `onboarding_templates`, `onboarding_tasks`, `onboarding_completions`, `training_modules`, `training_completions` | `VolunteerEligibilityService` (`isAcceptedOrOnboarded()`, `hasCompletedMandatoryOnboarding()`) |
| `SchedulingModule` | `shift_templates`, `shifts`, `shift_requirements`, `shift_assignments`, `shift_swap_requests`, `shift_attendance`, `checkin_tokens` | `SchedulingCoverageService` (`getOverlappingActiveAssignments()`, `checkCoverageAfterMealAbsence()`) |
| `MealsModule` | `meal_entitlements`, `meal_locations`, `meal_periods`, `meal_options`, `meal_reservations`, `meal_attendance`, `dietary_preferences` | `MealSummaryService` (volunteer personal meals, catering aggregate counts) |
| `EventsModule` | `volunteer_events`, `event_eligibility`, `event_registrations`, `event_waitlists`, `event_attendance`, `public_sessions`, `speakers`, `companies`, `attendee_agenda_items`, `meeting_requests` | `VolunteerEventsService`, `PublicCatalogService`, `AttendeeSandboxService` |
| `CommunicationModule` | `announcements`, `announcement_recipients`, `notifications` | `NotificationDispatchService` |
| `KnowledgeModule` | `documents`, `document_versions`, `document_chunks` | `KnowledgeAclService` (returns permitted version IDs for user scope) |
| `OperationsModule` | `operational_issues` | `OperationsIssueService` |
| `AiGatewayModule` | `ai_conversations`, `ai_tool_executions` | `AiOrchestratorProxyService` (enforces rate limits & circuit breaker) |
| `AuditModule` | `audit_logs`, `idempotency_records`, `outbox_events`, `integration_logs`, `data_retention_records` | `AuditWriterService`, `OutboxPublisherService`, `IdempotencyService` |
| `AnalyticsModule` | `analytics_daily_snapshots` | `AnalyticsQueryService` |

### 4.2 REST API v1 Specification

All endpoints live under `/api/v1`. Every request receives an `x-correlation-id` (or generates a UUIDv7 if absent). Every `POST`/`PUT`/`PATCH` booking or mutation endpoint accepts an `Idempotency-Key` header (mandatory on booking, swap, reservation, and MCP-triggered write routes).

**Standard Error Envelope (`RFC 9457` Problem Details):**
```json
{
  "type": "https://slush.internal/errors/meal-coverage-conflict",
  "title": "Operational shift coverage minimum would be breached",
  "status": 409,
  "detail": "Booking lunch 12:00-12:30 leaves 3 volunteers at Information Desk (minimum required: 4).",
  "correlationId": "0193f5a4-8c11-7b00-91a4-3f2b18d0a123",
  "code": "MEAL_COVERAGE_CONFLICT",
  "alternatives": [
    { "mealPeriodId": "...", "startsAt": "2027-11-18T12:30:00Z", "endsAt": "2027-11-18T13:00:00Z", "remainingCapacity": 14 }
  ]
}
```

| Domain | Method & Route | Priority | Required Scope / Role | Behavior & Invariants |
| :--- | :--- | :---: | :--- | :--- |
| **Auth** | `POST /auth/login` | `P0` | Public | Verify credentials, issue JWT access token (15m) + HttpOnly refresh cookie |
| **Auth** | `POST /auth/refresh` / `POST /auth/logout` | `P0` | Session | Rotate refresh token or revoke session |
| **Auth** | `GET /auth/me` | `P0` | Authenticated | Return user profile, active event roles, and team/area scopes |
| **OAuth 2.1** | `GET /.well-known/oauth-authorization-server` | `P0` | Public | OAuth 2.1 metadata for MCP clients (`PKCE S256`, `RFC 8707`) |
| **OAuth 2.1** | `GET /oauth/authorize` & `POST /oauth/token` | `P0` | Public / PKCE | Interactive consent screen + authorization code exchange bound to `resource` |
| **OAuth 2.1** | `POST /oauth/register` | `P0` | Public | Dynamic Client Registration (`RFC 7591`) for Claude / ChatGPT / Inspector |
| **Volunteers** | `POST /volunteers/applications` | `P0` | Authenticated | Create/submit application + record `consent_records` |
| **Volunteers** | `PATCH /volunteers/applications/:id/status` | `P0` | `TEAM_LEAD` (team) / `SLUSH_STAFF` | Transition state machine; on `ACCEPTED`, assign team & emit `VolunteerAccepted` |
| **Volunteers** | `GET /volunteers/me` | `P0` | `VOLUNTEER` | Own volunteer profile, assigned teams, lead contact |
| **Onboarding** | `GET /volunteers/me/onboarding` | `P0` | `VOLUNTEER` | Checklist tasks, versioned policy docs, completion % |
| **Onboarding** | `POST /volunteers/me/onboarding/tasks/:taskId/complete` | `P0` | `VOLUNTEER` | Record completion + acknowledged `document_version_id`; auto-promote to `ONBOARDED` when 100% required complete |
| **Teams** | `GET /teams/:id/volunteers` | `P0` | `TEAM_LEAD` / `VOLUNTEER_LEAD` (scoped) / `SLUSH_STAFF` | Scoped roster (excludes restricted dietary details) |
| **Shifts** | `POST /shifts` | `P0` | `TEAM_LEAD` (team) / `SLUSH_STAFF` | Create shift in operational area with capacity & requirements |
| **Shifts** | `GET /shifts/available` | `P0` | `VOLUNTEER`+ | Filter by date, time, team, area; includes server-computed `eligible` & `ineligibleReason` |
| **Shifts** | `GET /volunteers/me/shifts` | `P0` | `VOLUNTEER` | Personal upcoming/past shift assignments |
| **Shifts** | `POST /shifts/:id/book` | `P0` | `VOLUNTEER` (`Idempotency-Key`) | Atomic row-locked booking enforcing onboarding gate, capacity, overlap & rest buffer |
| **Shifts** | `POST /shifts/:id/cancel` | `P0` | `VOLUNTEER` (`Idempotency-Key`) | Enforce cancellation cutoff; `[P1]` auto-promote FIFO waitlist |
| **Shifts** | `POST /shifts/:id/override-assign` | `P0` | `TEAM_LEAD` / `VOLUNTEER_LEAD` (area) | Manual assign/reassign with mandatory `reason` in `audit_logs` |
| **Swaps** | `POST /shift-swaps` & `PATCH /shift-swaps/:id` | `P1` | `VOLUNTEER` / `VOLUNTEER_LEAD` | Request swap and transactional Lead approval |
| **Attendance** | `GET /volunteers/me/checkin-qr` | `P0` | `VOLUNTEER` | Short-lived (5 min) signed opaque token `{ jti, exp, sig }` |
| **Attendance** | `POST /attendance/checkin` | `P0` | `VOLUNTEER_LEAD` (area) / `TEAM_LEAD` / `SLUSH_STAFF` | Verify signed QR token or explicit `assignmentId`, mark `CHECKED_IN` |
| **Meals** | `GET /meals/available` | `P0` | `VOLUNTEER` | Return lunch/dinner periods with remaining capacity & real-time shift coverage safety status (`SAFE` / `BLOCKED_COVERAGE`) |
| **Meals** | `GET /volunteers/me/meals` | `P0` | `VOLUNTEER` | Own meal reservations + personal dietary preference |
| **Meals** | `POST /meals/reservations` | `P0` | `VOLUNTEER` (`Idempotency-Key`) | Atomic row-locked reservation enforcing entitlement, overlap, capacity, and $C_{\min}$ coverage check |
| **Meals** | `DELETE /meals/reservations/:id` | `P0` | `VOLUNTEER` (`Idempotency-Key`) | Cancel within cutoff window, release capacity |
| **Meals** | `GET /meals/catering-summary` | `P0` | `SLUSH_STAFF` | Aggregated reservations & dietary totals by period/location |
| **Events** | `GET /events` & `POST /events/:id/register` | `P0` | Scoped eligibility (`Idempotency-Key`) | Filter by `event_eligibility`; atomic capacity RSVP |
| **Public** | `GET /public/sessions`, `GET /public/speakers`, `GET /public/companies`, `GET /public/venue` | `P0` | Public | Synthetic public Slush catalog backing attendee portal & Public MCP tools |
| **Attendee** | `GET /attendee/agenda` & `POST /attendee/meetings` | `P0` | `ATTENDEE`+ (`Idempotency-Key`) | Demo attendee itinerary & meeting request sandbox |
| **Comms** | `GET /announcements` & `POST /announcements` | `P0` | Role-scoped | Query permitted channels; publish Global/Team/Lead/Shift/Event/Emergency notices |
| **Comms** | `POST /announcements/:id/acknowledge` | `P0` | Target recipient | Record read acknowledgement timestamp |
| **Ops** | `GET /operations/overview` | `P0` | `VOLUNTEER_LEAD` (area) / `TEAM_LEAD` / `SLUSH_STAFF` | Scoped coverage, onboarding, meal demand, attendance, and issue metrics |
| **Ops** | `POST /operations/issues` & `PATCH /operations/issues/:id` | `P0`/`P1` | `VOLUNTEER_LEAD`+ | Report and resolve/escalate area operational issues |
| **AI** | `POST /ai/chat` | `P0` | Authenticated (`ATTENDEE`+) | Validate user scope, forward to `apps/ai-service`, enforce quota & timeout |
| **Audit** | `GET /audit-logs` | `P0` | `SUPER_ADMIN` / `SLUSH_STAFF` / `AUDITOR` | Paginated immutable audit log query |

---

## 5. Slush Remote MCP Server Architecture (`apps/mcp-server`)

### 5.1 Transport & OAuth 2.1 Security Flow

`apps/mcp-server` implements the **Model Context Protocol** using `@modelcontextprotocol/server` (TypeScript SDK v2) with **Streamable HTTP** at `POST /mcp` (and `GET /mcp` / `DELETE /mcp` session semantics where stateful SSE notifications are used, defaulting to clean stateless JSON-RPC compatibility for horizontal scalability).

```mermaid
sequenceDiagram
    autonumber
    actor User as Volunteer (in Claude / ChatGPT)
    participant Client as External AI Host
    participant MCP as Slush MCP Server (/mcp)
    participant Auth as NestJS OAuth 2.1 AS
    participant API as NestJS Operations API
    participant DB as PostgreSQL

    Client->>MCP: POST /mcp (tools/call get_my_shifts, unauthenticated)
    MCP-->>Client: 401 Unauthorized + WWW-Authenticate (resource_metadata=/.well-known/oauth-protected-resource)
    Client->>MCP: GET /.well-known/oauth-protected-resource (RFC 9728)
    MCP-->>Client: resource URL + authorization_servers + supported scopes
    Client->>Auth: OAuth 2.1 Auth Code + PKCE S256 + resource indicator (RFC 8707)
    User->>Auth: Authenticates & grants volunteer:read + volunteer:write scopes
    Auth-->>Client: Access Token (aud=https://api.example.com/mcp, scopes)

    Client->>MCP: POST /mcp (Bearer token, get_my_volunteer_profile + get_my_shifts)
    MCP->>MCP: Verify JWT signature, aud/resource binding, scope
    MCP->>API: GET /api/v1/volunteers/me + /volunteers/me/shifts (Bearer token)
    API-->>MCP: Structured shift & profile data
    MCP-->>Client: Structured JSON + text summary

    Client->>MCP: POST /mcp (get_available_meal_slots)
    MCP->>API: GET /api/v1/meals/available
    API->>API: SchedulingCoverageService validates active shift coverage >= C_min
    API-->>MCP: Safe slots + blocked slots with reason
    MCP-->>Client: Available slots (+ ui://slush/meal-picker.html if host supports MCP Apps)

    User->>Client: Selects 12:30-13:00 slot & confirms booking
    Client->>MCP: POST /mcp (book_meal_slot, mealPeriodId, idempotencyKey, confirmed=true)
    MCP->>API: POST /api/v1/meals/reservations (Idempotency-Key)
    API->>DB: BEGIN -> Lock meal_period -> Check coverage -> Insert reservation -> Audit -> Outbox -> COMMIT
    DB-->>API: Committed
    API-->>MCP: 201 Created (MealReservationDTO)
    MCP-->>Client: Confirmed reservation details
```

### 5.2 Complete MCP Tool Catalogue

| Group | Tool Name | Mode | Required OAuth Scope | Priority | Confirmation & Idempotency |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **Public** | `search_events` | Read | `slush:public` (or unauth public) | `P0` | No |
| **Public** | `get_event_details` | Read | `slush:public` | `P0` | No |
| **Public** | `search_speakers` | Read | `slush:public` | `P0` | No |
| **Public** | `search_companies` | Read | `slush:public` | `P0` | No |
| **Public** | `search_venue_information` | Read | `slush:public` | `P0` | No |
| **Public** | `search_event_faq` | Read | `slush:public` | `P0` | No |
| **Attendee** | `get_my_agenda` | Read | `slush:attendee:read` | `P0` | No |
| **Attendee** | `search_my_meetings` | Read | `slush:attendee:read` | `P0` | No |
| **Attendee** | `suggest_agenda` | Read | `slush:attendee:read` | `P0` | No |
| **Attendee** | `find_meeting_slots` | Read | `slush:attendee:read` | `P0` | No |
| **Attendee** | `request_meeting` | **Write** | `slush:attendee:write` | `P0` | Explicit confirm + `idempotencyKey` |
| **Volunteer** | `get_my_volunteer_profile` | Read | `slush:volunteer:read` | `P0` | No |
| **Volunteer** | `get_my_shifts` | Read | `slush:volunteer:read` | `P0` | No |
| **Volunteer** | `get_available_shifts` | Read | `slush:volunteer:read` | `P0` | No (`ui://slush/shift-picker`) |
| **Volunteer** | `book_volunteer_shift` | **Write** | `slush:volunteer:write` | `P0` | Explicit confirm + `idempotencyKey` |
| **Volunteer** | `cancel_volunteer_shift` | **Write** | `slush:volunteer:write` | `P0` | Explicit confirm + `idempotencyKey` |
| **Volunteer** | `get_my_meals` | Read | `slush:volunteer:read` | `P0` | No |
| **Volunteer** | `get_available_meal_slots` | Read | `slush:volunteer:read` | `P0` | No (`ui://slush/meal-picker`) |
| **Volunteer** | `book_meal_slot` | **Write** | `slush:volunteer:write` | `P0` | Explicit confirm + `idempotencyKey` |
| **Volunteer** | `get_my_volunteer_events` | Read | `slush:volunteer:read` | `P0` | No |
| **Volunteer** | `register_for_volunteer_event` | **Write** | `slush:volunteer:write` | `P0` | Explicit confirm + `idempotencyKey` |
| **Volunteer** | `get_team_information` | Read | `slush:volunteer:read` | `P0` | No |
| **Volunteer** | `search_volunteer_knowledge` | Read | `slush:volunteer:read` | `P0` | No |
| **Lead** | `get_team_roster` | Read | `slush:lead:read` | `P1` | No (scoped to Lead's area/team) |
| **Lead** | `get_shift_coverage` | Read | `slush:lead:read` | `P1` | No |
| **Lead** | `get_team_attendance` | Read | `slush:lead:read` | `P1` | No |
| **Lead** | `get_pending_swap_requests` | Read | `slush:lead:read` | `P1` | No |
| **Lead** | `approve_shift_swap` | **Write** | `slush:lead:write` | `P1` | Explicit confirm + `idempotencyKey` |
| **Lead** | `create_team_announcement` | **Write** | `slush:lead:write` | `P1` | Explicit confirm (`draftOnly` supported) |
| **Lead** | `report_operational_issue` | **Write** | `slush:lead:write` | `P1` | Explicit confirm + `idempotencyKey` |

> [!NOTE]
> **MCP Apps UI Standard (`[P1]`):** Read tools such as `get_available_shifts`, `get_available_meal_slots`, and `get_my_shifts` attach `_meta.ui.resourceUri` (`ui://slush/shift-picker`, `ui://slush/meal-picker`, `ui://slush/schedule`) built with `@modelcontextprotocol/ext-apps` so ChatGPT and Claude can render interactive cards, while still returning complete JSON + text `content` blocks for plain-text clients. Staff management tools are intentionally excluded from the public MCP server interface.

---

## 6. AI Service & Hybrid RAG Architecture (`apps/ai-service`)

### 6.1 LangGraph Orchestrator State Flow

```mermaid
flowchart LR
    req["POST /ai/chat\n(Validated User Scope + Prompt)"] --> classify["Intent & Risk Classifier\n(Info Query vs Action Request)"]
    classify -->|"Knowledge Question"| acl["Resolve Permitted Knowledge Collections\n(visibility, team_id, area_id, valid_dates)"]
    acl --> retrieve["Hybrid Retrieval\n(PostgreSQL FTS + pgvector HNSW + RRF)"]
    retrieve --> ground["Grounded Answer Synthesis\n(Strict Citations + Escalation Fallback)"]

    classify -->|"Schedule / Meal / Event Read"| apiRead["Call NestJS Read Endpoints\n(User Bearer Token)"]
    apiRead --> ground

    classify -->|"Write Request (Book / Cancel)"| preview["Pre-Check Conflicts & Policy\n(Draft Action Summary)"]
    preview --> confirm{"Explicit User\nConfirmation?"}
    confirm -->|"Not Yet"| askConfirm["Return Confirmation Card / Prompt\n(Zero State Change)"]
    confirm -->|"Confirmed"| apiWrite["Call NestJS Write Endpoint\n(Idempotency-Key + Audit)"]
    apiWrite --> ground
```

### 6.2 Security & Isolation Controls
1. **Pre-LLM Filtering:** SQL retrieval filters `documents` by `visibility` (`PUBLIC`, `VOLUNTEER_GLOBAL`, `TEAM_SCOPED`, `LEAD_ONLY`, `STAFF_ONLY`), `team_id`, and `effective_from <= NOW() <= effective_until` **before** ranking or passing chunks to the LLM.
2. **Minimal Context Sending:** Full volunteer rows, emails, phone numbers, emergency contacts, and dietary details are **never** injected into external LLM prompts unless explicitly required (e.g., volunteer's own first name and shift location).
3. **Timeout & Circuit Breaker:** `AiGatewayModule` in NestJS applies a strict per-user rate limit and 8-second upstream timeout; if the AI service is saturated or offline, the Operations Hub continues operating at 100% capacity with a graceful "Assistant temporarily unavailable" state.

---

## 7. Event-Driven Outbox & Background Workers (`workers/`)

State changes emit domain events into `outbox_events` inside the **same database transaction** as the business mutation:

| Domain Event | Triggering Transaction | Async Worker Side Effects |
| :--- | :--- | :--- |
| `VolunteerAccepted` | Application -> `ACCEPTED` | Instantiate team onboarding checklist; queue welcome notification |
| `OnboardingCompleted` | Final required task completed -> `ONBOARDED` | Unlock eligible shift booking; send ready-to-book notification |
| `ShiftBooked` / `ShiftCancelled` | Shift assignment commit | Send confirmation; on cancellation (`[P1]`), notify Lead & promote FIFO waitlist |
| `ShiftCheckedIn` | Lead QR/list check-in | Update analytics counter; clear pending attendance alerts |
| `MealBooked` / `MealCancelled` | Meal reservation commit | Update period utilization metrics; send confirmation |
| `AnnouncementPublished` | Announcement publish commit | Fan out `announcement_recipients` & dispatch priority notifications |
| `DocumentPublished` | New `document_version` created | `workers/ingestion` chunks markdown and stores `pgvector` embeddings |

Workers poll `outbox_events` using `SELECT ... FROM outbox_events WHERE status = 'PENDING' AND next_attempt_at <= NOW() ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED`, execute idempotently, retry with exponential backoff (max 5 attempts), and quarantine failures to `DEAD_LETTER`.

---

## 8. Infrastructure, Deployment & Production Scalability

### 8.1 Prototype Deployment: Oracle Cloud Always Free ARM64 (`2 OCPUs`, `12 GB RAM`)

All containers build multi-arch `linux/arm64` images and run under Docker Compose behind Nginx (`TLS 1.3`, Cloudflare DNS):

| Container / Service | RAM Limit | CPU Weight | Role |
| :--- | :---: | :---: | :--- |
| `postgres` (`pgvector/pgvector:pg16`) | `2048 MB` | High | Primary transactional + FTS + vector DB (never exposed publicly) |
| `ai-service` (Python + LangGraph) | `1536 MB` | Low (Isolated) | RAG orchestration & embedding queries |
| `api` (NestJS Operations API) | `768 MB` | High | Core REST API, OAuth 2.1, transactions |
| `web` (Next.js Standalone) | `512 MB` | Medium | Volunteer / Lead / Staff / Attendee PWA |
| `worker` (Outbox / Ingestion / Notifications) | `512 MB` | Medium | Background event & document processor |
| `mcp-server` (TypeScript SDK v2) | `384 MB` | Medium | Streamable HTTP `/mcp` server |
| `nginx` (Reverse Proxy) | `128 MB` | High | TLS termination, `/mcp` routing, rate-limit zones |
| **Total Allocated App Containers** | **5,888 MB** | — | Leaves **~6.1 GB** for Linux OS, page cache, Docker overhead, and optional monitoring profile |

### 8.2 Production Scale-Out Architecture (12,000+ Attendees / Hundreds of RPS)

To demonstrate engineering readiness beyond the Oracle Free Tier prototype without claiming the single VM handles Slush production traffic:

1. **Database Tier:** Managed HA PostgreSQL (Primary + Sync Standby) with **Read Replicas** dedicated to Analytics and RAG queries, fronted by **PgBouncer** in transaction pooling mode. Partition `audit_logs` and `outbox_events` by `event_id` / month.
2. **Stateless Application Tier:** Multiple replicas of `api`, `mcp-server`, and `web` behind an L7 load balancer with CDN caching for static assets and public event catalogs.
3. **Cache & Rate Limiting:** Managed **Redis Cluster** for distributed token-bucket rate limiting (by Tier 1/2/3 priority), short-lived public catalog caching, and distributed OAuth revocation checks.
4. **Worker Pools & Messaging:** Dedicated autoscaling pools for Notifications, AI/Ingestion, and Analytics; Outbox relay publishes to managed Kafka / Cloud Pub/Sub with dead-letter queues.
5. **Resilience & DR:** Automated encrypted daily snapshots + continuous WAL Point-in-Time Recovery (PITR) across availability zones; RPO < 5 minutes, RTO < 30 minutes verified via staging restore drills.

### 8.3 Observability & Load Testing (`k6`)

- **Tracing & Logs:** OpenTelemetry SDK across `api`, `mcp-server`, `ai-service`, and `worker` exporting spans (`traceparent`) and structured JSON logs (redacting authorization headers, emails, and raw tokens).
- **Metrics & Dashboards:** Prometheus scrapes `/metrics` endpoints; Grafana visualizes Tier 1 booking P95/P99 latency, PostgreSQL lock wait time, outbox queue lag, and MCP tool success/error breakdown.
- **k6 Repeatable Benchmarks (Target Verification Scenarios):**
  - Volunteer login burst: `200 VUs`
  - Shift browsing: `300 VUs`
  - Simultaneous last-slot meal/shift contention: `100 concurrent VUs` asserting **0 overbookings** and **0 $C_{\min}$ violations**
  - Check-in burst: `200 req/min`
  - MCP search concurrency: `100 VUs`

### 8.4 CI/CD Pipeline (GitHub Actions)

1. **PR Gate:** `pnpm lint`, TypeScript (`tsc --noEmit`) + Python (`mypy`/`ruff`), unit tests, PostgreSQL service-container integration tests (including concurrency race tests and RBAC cross-team tests).
2. **Build & Security Scan:** Multi-stage `linux/arm64` container builds, `pnpm audit` / `pip-audit`, Trivy image scan.
3. **Staging Deploy & Health Check:** Immutable migration check (`drizzle/prisma migrate deploy` dry-run reviewed), deploy to Oracle staging, smoke check `/health/ready` and MCP Inspector tool-discovery check.
4. **Manual Approval Gate:** Required before promoting any release or schema migration to live event environments.
