# Slush Operations & Intelligence Platform

An AI-native event operations platform built around a **Streamable HTTP Remote MCP Server**, a **role-scoped LangGraph + `pgvector` RAG orchestrator**, and an **ACID-transactional Operations Hub** for volunteers, volunteer leads, team leads, and staff.

> **Demonstration & Scope Notice:** This project is created solely by the author **strictly for demonstration purposes** and is **not for sale or resale**. It is an independent engineering prototype built to explore and showcase how a **Slush MCP tool** and supporting event operations platform could work, using deterministic synthetic data (`300` volunteers, `150` shifts, `30` meal periods, `40` knowledge docs). It preserves Slush's publicly documented volunteer hierarchy (Team Leads, Volunteer Leads, Volunteers) and does not represent, assume, or replace Slush's official internal production systems.

---

## Why This Architecture

Most AI/MCP demos bolt an LLM directly onto a database. That breaks down fast on live event days: prompt injection can bypass UI checks, concurrent tool calls can overbook shifts, and AI traffic spikes can starve check-in endpoints.

This repository enforces three structural boundaries:

1. **Zero direct database access from MCP or AI mutations.** `apps/mcp-server` and `apps/ai-service` call `apps/api` (NestJS) using the caller's own OAuth 2.1 / JWT bearer token. Every booking rule, `Idempotency-Key`, RBAC scope check, and `audit_logs` write executes identically whether triggered from a browser, Claude, or ChatGPT.
2. **Pre-LLM access control in SQL.** Hybrid retrieval (`tsvector` + `pgvector` HNSW fused via RRF) filters `documents` by `visibility`, `team_id`, and effective dates *inside* the SQL CTE before any chunk enters the LangGraph prompt.
3. **Workload isolation.** Critical venue transactions (QR check-in, shift booking, $C_{\min}$-guarded meal reservations) sit in Tier 1 with row-level locks (`FOR UPDATE`), isolated from Tier 3 AI rate limits and `8s` circuit breakers.

---

## 1. Slush Remote MCP Server (`apps/mcp-server`)

The MCP server implements the Model Context Protocol (`@modelcontextprotocol/sdk`) over **Streamable HTTP** (`POST /mcp`) and acts as an **OAuth 2.1 Resource Server** (`RFC 9728` Protected Resource Metadata, `RFC 8707` resource binding, `RFC 7591` dynamic client registration, and `PKCE S256`).

![MCP Connector Studio and OAuth 2.1 Setup](./Images/Pasted%20image%20%287%29.png)

### Interactive MCP Studio (`/mcp`) & Live Wire Inspection

The web app includes a dedicated **MCP Connector Studio** (`http://localhost:3100/mcp`) for minting dynamic OAuth 2.1 clients, exporting ready-to-paste configurations for **Claude**, **ChatGPT**, and **MCP Inspector**, and executing any of the **30 tools** live with raw JSON-RPC / SSE inspection.

![Live Streamable HTTP Tool Execution in MCP Studio](./Images/Pasted%20image%20%288%29.png)

### Tool Surface (30 Tools + 3 MCP Apps UI Resources)

| Namespace | Scope | Tools | Execution Guard |
| :--- | :--- | :--- | :--- |
| **Public** (6) | `slush:public` | `search_events`, `get_event_details`, `search_speakers`, `search_companies`, `search_venue_information`, `search_event_faq` | Read-only; unauthenticated access allowed |
| **Attendee** (5) | `slush:attendee:read\|write` | `get_my_agenda`, `search_my_meetings`, `suggest_agenda`, `find_meeting_slots`, `request_meeting` | Writes require `confirmed=true` + `Idempotency-Key` |
| **Volunteer Read** (8) | `slush:volunteer:read` | `get_my_volunteer_profile`, `get_my_shifts`, `get_available_shifts`, `get_my_meals`, `get_available_meal_slots`, `get_my_volunteer_events`, `get_team_information`, `search_volunteer_knowledge` | Scoped to authenticated user & team ACL |
| **Volunteer Write** (4) | `slush:volunteer:write` | `book_volunteer_shift`, `cancel_volunteer_shift`, `book_meal_slot`, `register_for_volunteer_event` | Confirmation gate (`confirmed=true`) + `Idempotency-Key` |
| **Volunteer Lead** (7, P1) | `slush:lead:read\|write` | `get_team_roster`, `get_shift_coverage`, `get_team_attendance`, `get_pending_swap_requests`, `approve_shift_swap`, `create_team_announcement`, `report_operational_issue` | Area/team-scoped; `create_team_announcement` supports `draftOnly` |

* **OAuth Discovery:** `GET http://localhost:4300/.well-known/oauth-protected-resource` returns the `RFC 9728` metadata; unauthenticated `tools/call` requests for protected tools return `401` with `WWW-Authenticate`.
* **MCP Apps UI (`[P1]`):** Registers `ui://slush/schedule`, `ui://slush/shift-picker`, and `ui://slush/meal-picker` (`text/html;profile=mcp-app`) while keeping plain-text JSON tool results complete for headless clients.

Verify tool and UI resource discovery with MCP Inspector CLI:

```bash
npx -y @modelcontextprotocol/inspector --cli http://localhost:4300/mcp --transport http --method tools/list
npx -y @modelcontextprotocol/inspector --cli http://localhost:4300/mcp --transport http --method resources/list
```

---

## 2. Role-Aware Hybrid RAG (`apps/ai-service`)

A Python FastAPI + **LangGraph** `StateGraph` (`classify -> deny | rag | ops_read | ops_write`) backing `POST /api/v1/ai/chat` via `AiGatewayModule`:

* **Hybrid Retrieval:** Combines PostgreSQL `tsvector` lexical ranking and `pgvector` HNSW cosine similarity (`m=16, ef_construction=64`) using Reciprocal Rank Fusion (`1 / (60 + rank)`).
* **Zero Cross-Team Leakage:** `ATTENDEE` queries are restricted to `PUBLIC` documents; `vol.mktg` cannot retrieve `Production Team` manuals even when asked directly.
* **Explicit Write Confirmation:** Action intents (`"Book lunch for me"`) resolve a shift-safe meal slot and pause with `requiresConfirmation: true` and a `pendingAction` payload until the user clicks confirm.

![Role-Aware LangGraph AI Assistant with Grounded Citations](./Images/Pasted%20image%20%285%29.png)

---

## 3. Operations Hub & Transactional Core (`apps/api` + `apps/web`)

Built with NestJS (modular monolith), Next.js 15 App Router, and PostgreSQL 16 + `pgvector` (62 tables, transactional `outbox_events`, and append-only `audit_logs`).

### Volunteer Experience & Onboarding Gate
Accepted volunteers complete team-configured onboarding tasks (including versioned policy acknowledgements) before the server unlocks shift booking.

![Volunteer Home with Next Shift, Onboarding, and Meal Status](./Images/Pasted%20image.png)

### Row-Locked Shift Scheduling, Waitlists & Swaps
Shift bookings lock the target `shifts` row `FOR UPDATE`, check the 30-minute minimum rest interval across active assignments, and prevent overbooking under concurrent requests. Full shifts support FIFO waitlists with automatic promotion on cancellation, shift swap requests, and `.ics` calendar export.

![Shifts Day-Column Slot Grid](./Images/Pasted%20image%20%282%29.png)

### Shift-Coverage-Aware Meal Reservations ($C_{\min}$ Guard)
Reserving a lunch or dinner slot locks `meal_periods` and affected `operational_areas` in deterministic `ORDER BY id ASC` order to prevent deadlocks, ensuring active post staffing never drops below `min_coverage`. Individual dietary preferences are isolated from Volunteer Leads and aggregated only for Catering Staff.

![Shift-Aware Meal Reservations and Private Dietary Preference](./Images/Pasted%20image%20%283%29.png)

### Events, Lead Check-In & Staff Operations Command
* **QR Check-In:** Volunteers present a 5-minute HMAC-signed opaque QR token (`{ jti, exp }`, zero PII); Leads verify tokens or check in directly from a searchable area roster.
* **Staff Command:** Cross-team coverage metrics, understaffed shift alerts, application review queue, catering CSV export, and scoped announcements.

| Volunteer Events & Eligibility | Staff Operations Command |
| :---: | :---: |
| ![Volunteer Events](./Images/Pasted%20image%20%284%29.png) | ![Staff Operations Command](./Images/Pasted%20image%20%286%29.png) |

---

## 4. Repository Structure & Documentation

```text
slush/
├── apps/
│   ├── api/            # NestJS modular monolith (Identity/OAuth 2.1, Scheduling, Meals, Knowledge, AI Gateway, Audit)
│   ├── mcp-server/     # Streamable HTTP MCP server (30 tools + 3 ui:// resources)
│   ├── ai-service/     # Python FastAPI + LangGraph hybrid-RAG orchestrator
│   └── web/            # Next.js 15 App Router PWA
├── packages/
│   ├── database/       # Versioned SQL migrations (0001, 0002) + deterministic synthetic seed
│   ├── permissions/    # Team/area RBAC scope evaluators
│   ├── validation/     # Shared Zod schemas
│   ├── shared-types/   # Domain types & ProblemDetails contracts
│   └── api-client/     # Typed REST client
├── workers/outbox/     # Transactional outbox dispatcher (FOR UPDATE SKIP LOCKED)
├── infrastructure/
│   ├── docker/         # Multi-stage ARM64-ready Dockerfiles
│   ├── nginx/          # TLS 1.3 reverse proxy & Streamable HTTP routing
│   ├── monitoring/     # Prometheus scrape config
│   ├── k6/             # Concurrency & throughput load tests
│   └── deployment/     # Oracle Cloud Always Free ARM64 deployment guide
└── docs/
    ├── 01-prd.md
    ├── 02-system-architecture.md
    ├── 03-database-design.md
    ├── 04-ui-ux-specification.md
    └── 05-production-grade-blueprint.md
```

---

## 5. Local Quickstart

### Prerequisites
* Node.js `>= 22`, `pnpm` (`npx -y pnpm@9.15.0`), Python `>= 3.12` (`uv`), Docker & Docker Compose v2.

### Run the Full Stack

```bash
# 1. Start PostgreSQL (pgvector) and initialize schema + deterministic synthetic data
docker compose up -d postgres
npx -y pnpm@9.15.0 install
npx -y pnpm@9.15.0 db:migrate
npx -y pnpm@9.15.0 db:seed

# 2. Build and start all 6 containers
docker compose up --build -d
```

### Local Endpoints & Demo Accounts
* **Web UI & Role Selector:** http://localhost:3100
* **MCP Connector Studio:** http://localhost:3100/mcp
* **Remote MCP Endpoint:** http://localhost:4300/mcp
* **Operations API & OAuth 2.1:** http://localhost:4200/api/v1/health
* **AI Orchestrator:** http://localhost:8100/health

Seeded demo accounts (password for all: `SlushDemo2027!`):
* `vol.prod@demo.slush.internal` — Production Volunteer
* `vol.mktg@demo.slush.internal` — Marketing Volunteer
* `vlead.info@demo.slush.internal` — Info Desk Volunteer Lead
* `lead.prod@demo.slush.internal` — Production Team Lead
* `staff@demo.slush.internal` — Slush Staff
* `attendee@demo.slush.internal` — Attendee
* `auditor@demo.slush.internal` — Read-Only Auditor

---

## 6. Verification & Tests

```bash
# Monorepo typecheck & build
npx -y pnpm@9.15.0 typecheck
npx -y pnpm@9.15.0 build

# API integration, concurrency race, OAuth 2.1, C_min meal guard & P1 tests (13 tests across 5 suites)
npx -y pnpm@9.15.0 --filter @slush/api test

# Python LangGraph & pre-LLM ACL retrieval tests (2 tests)
cd apps/ai-service && .venv/bin/python -m pytest -v

# k6 load test (optional, requires k6 installed)
k6 run infrastructure/k6/shift-meal-concurrency.js
```
