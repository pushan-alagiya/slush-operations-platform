# Slush Operations & Intelligence Platform — Production-Grade Engineering Blueprint

**Document ID:** `SLUSH-PROD-005`  
**Version:** `1.0.0`  
**Status:** Production Architecture & Evolution Playbook  
**Last Updated:** `2026-12-16`  
**Related Documents:** [01-prd.md](file:///home/pushan/Projects/slush/docs/01-prd.md), [02-system-architecture.md](file:///home/pushan/Projects/slush/docs/02-system-architecture.md), [03-database-design.md](file:///home/pushan/Projects/slush/docs/03-database-design.md), [04-ui-ux-specification.md](file:///home/pushan/Projects/slush/docs/04-ui-ux-specification.md)

---

## 1. Purpose & Prototype-to-Production Gap Matrix

This document specifies how the working **Slush Operations & Intelligence Platform** prototype in this repository evolves into a **production-grade, high-availability event system** capable of serving Slush's stated event-day scale (12,000+ attendees, hundreds of requests per second, and ~1,600–1,800 volunteers on-site) without compromising transactional correctness, security, or operational resilience.

### 1.1 Implemented Prototype vs. Production Target

| Capability | Current Prototype (Verified in Repo) | Production-Grade Evolution |
| :--- | :--- | :--- |
| **Compute & Runtime** | Single-node Docker Compose (`postgres`, `api`, `mcp-server`, `ai-service`, `web`, `worker`) | Multi-AZ Kubernetes (or Cloud Run/ECS) with Horizontal Pod Autoscaling + CDN for `apps/web` static assets |
| **Database** | Single `pgvector/pgvector:pg16` container | Managed HA PostgreSQL (Primary + Sync Standby) + **Read Replicas** (Analytics/RAG) + **PgBouncer** pooling |
| **Rate Limiting & Cache** | In-memory `Map` in [ai-gateway.module.ts](file:///home/pushan/Projects/slush/apps/api/src/modules/ai-gateway/ai-gateway.module.ts) + Nginx zones | Distributed **Redis Cluster** token-bucket rate limits + short-TTL public catalog & JWKS cache |
| **Event Bus & Workers** | Single [workers/outbox](file:///home/pushan/Projects/slush/workers/outbox/src/index.ts) polling `outbox_events` (`SKIP LOCKED`) | Outbox relay -> Managed Kafka / Cloud Pub/Sub with dedicated **Notification**, **Ingestion**, and **Analytics** worker pools + DLQ |
| **Auth & Signing** | `HS256` JWT + HMAC-SHA256 QR tokens (`JWT_SECRET`, `QR_SIGNING_SECRET` in `.env`) | Asymmetric **EdDSA / RS256** with `/.well-known/jwks.json` key rotation, Vault/KMS secrets, and Slush IdP federation |
| **AI & Embeddings** | Deterministic offline embeddings + extractive LangGraph synthesis ([graph.py](file:///home/pushan/Projects/slush/apps/ai-service/app/graph.py)) | Managed LLM/embedding providers with token budgets, semantic guardrails, fallback providers, and automated RAG evals |
| **Observability** | `x-correlation-id`, `traceparent`, Prometheus `/metrics`, [prometheus.yml](file:///home/pushan/Projects/slush/infrastructure/monitoring/prometheus.yml) | OTel Collector -> Distributed Tracing (Tempo/Jaeger), Prometheus + Grafana alerts, PII-scrubbed JSON logs, Sentry |

---

## 2. Production High-Availability Topology

```mermaid
flowchart TB
    cdn["Cloudflare DNS / WAF / CDN\n(DDoS Protection, Static Cache, TLS 1.3)"]
    lb["L7 Ingress / Load Balancer\n(Rate Limits, Path Routing)"]

    subgraph Compute["Multi-AZ Stateless Compute Tier"]
        web["apps/web Replicas (Next.js)"]
        api["apps/api Replicas (NestJS)\nTier 1 & 2 Traffic"]
        mcp["apps/mcp-server Replicas\n(Streamable HTTP + OAuth 2.1)"]
        ai["apps/ai-service Replicas\n(Isolated Tier 3 Pool)"]
    end

    subgraph Workers["Dedicated Async Worker Pools"]
        relay["Outbox Relay"]
        notifW["Notification Workers\n(Email / Web Push)"]
        ingestW["Knowledge Ingestion Workers\n(Chunking + Embeddings)"]
        analyticsW["Analytics Rollup Workers"]
    end

    subgraph Data["Managed Stateful Data Tier"]
        redis[("Redis Cluster\n(Rate Limits, Cache, Revocation)")]
        pgb["PgBouncer Pooler\n(Transaction Mode)"]
        pgPrim[("PostgreSQL Primary\n+ Sync Standby (Multi-AZ)")]
        pgRep[("PostgreSQL Read Replicas\n(RAG + Reporting)")]
        kafka[("Managed Kafka / PubSub\n+ Dead-Letter Topics")]
        obj[("Object Storage\n(Docs, Backups, Exports)")]
    end

    cdn --> lb
    lb --> web
    lb --> api
    lb --> mcp
    api -->|"8s Circuit Breaker"| ai
    mcp -->|"Scoped Bearer HTTP"| api

    api --> redis
    api --> pgb
    ai -->|"Read-Only ACL Queries"| pgRep
    pgb --> pgPrim
    pgPrim -->|"Streaming Replication"| pgRep

    pgPrim --> relay
    relay --> kafka
    kafka --> notifW
    kafka --> ingestW
    kafka --> analyticsW
    analyticsW --> pgPrim
    pgPrim -->|"Encrypted WAL + Snapshots"| obj
```

---

## 3. Database Scaling, Partitioning & Zero-Downtime Migrations

### 3.1 Connection Pooling (`PgBouncer`)
NestJS `apps/api` replicas and `workers/` must connect through **PgBouncer in `transaction` pooling mode** rather than opening direct connections to PostgreSQL:
- **Formula:** Keep PostgreSQL `max_connections` bounded (e.g., `200`), reserve `20` for admin/replication/monitoring, and let PgBouncer multiplex `2,000+` app client connections into `~120` active server connections.
- **Read/Write Split:** Transactional mutations (`bookShift`, `reserveMeal`, `checkInVolunteer`, `OAuth`) always target `pgPrim` via PgBouncer. Heavy read queries (`AnalyticsModule`, `KnowledgeController` hybrid RAG, `catering-summary`) route to `pgRep` (tolerating `< 100ms` replication lag).

### 3.2 Table Partitioning Path
As multi-year event history grows, partition append-only high-volume tables in [0001_init_p0_schema.sql](file:///home/pushan/Projects/slush/packages/database/migrations/0001_init_p0_schema.sql) by range (`created_at` monthly) or list (`event_id`):
- `audit_logs` (monthly range partitions; cold partitions archived to encrypted object storage after retention window).
- `outbox_events` (daily/weekly partitions so `DROP TABLE` replaces expensive `VACUUM` after delivery).
- `ai_tool_executions` (monthly partitions).

### 3.3 Zero-Downtime Schema Migrations (Expand-and-Contract)
1. **Never** run `ALTER TABLE ... ADD COLUMN ... DEFAULT` with table rewrites or destructive `DROP COLUMN` during live event days.
2. Use **Expand-and-Contract**:
   - *Expand:* Add nullable column or new table -> deploy code writing both old & new -> backfill in small batches.
   - *Contract:* Switch reads to new column -> remove old writes -> drop old column post-event.
3. Require manual PR approval + staging dry-run in [ci.yml](file:///home/pushan/Projects/slush/.github/workflows/ci.yml) before applying migrations to production.

---

## 4. Workload Isolation & Three-Tier Service Priority

During peak venue ingress (e.g., 08:30–10:00 EET), AI assistant spikes must **never** exhaust database connections, CPU, or event-loop capacity needed for check-in and shift/meal transactions.

| Priority Tier | Workloads | Isolation Mechanism | Degraded Fallback Behavior |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Critical** | QR check-in, shift booking/cancel, meal reservation ($C_{\min}$), incident reporting, OAuth token validation | Dedicated `api` pod pool, highest PgBouncer priority, strict `< 5s` statement timeout | Never shed; protected by Tier 2/3 rate limits |
| **Tier 2 — Standard** | Schedule browsing, onboarding checklists, scoped announcements, Lead/Staff dashboards | Read-replica queries where eventual consistency is safe; Redis short-TTL caching | Serve slightly stale cached schedules (`15s` TTL) under extreme DB load |
| **Tier 3 — Best-Effort** | LangGraph AI chat (`/api/v1/ai/chat`), hybrid RAG, catering CSV exports, analytics snapshots | Separate `ai-service` deployment, Redis distributed rate limits (`20 req/min/user`), `8s` circuit breaker | Return graceful `"AI temporarily unavailable — core Operations Hub unaffected"` response |

---

## 5. Event-Driven Messaging & Worker Pools

The prototype's `outbox_events` table guarantees **at-least-once** emission inside the same ACID transaction as shift, meal, application, and announcement commits. In production:

1. **Outbox Relay:** A dedicated Debezium CDC connector (or lightweight Go/TS relay) streams `outbox_events` rows into Kafka/PubSub topics (`slush.volunteer.events`, `slush.scheduling.events`, `slush.comms.events`).
2. **Idempotent Consumers:** Every worker (`notifications`, `ingestion`, `analytics`) tracks processed `event_id` / `correlation_id` in an idempotency store so duplicate deliveries never send duplicate emails or double-count metrics.
3. **Retry & Dead-Letter Queue (DLQ):** Transient failures retry with exponential backoff + jitter (`1s`, `5s`, `30s`, `2m`, `10m`); permanent failures route to a DLQ with Grafana alerts and a replay CLI runbook.

---

## 6. AI & Remote MCP Production Hardening

### 6.1 OAuth 2.1 & Asymmetric Key Rotation
- Replace symmetric `JWT_SECRET` signing with **asymmetric `EdDSA` (Ed25519) or `RS256`** keys stored in Cloud KMS / HashiCorp Vault, publishing public verification keys at `GET /.well-known/jwks.json`.
- Enforce strict `RFC 8707` `aud` (`resource`) binding so tokens minted for `https://ops.yourdomain.com/mcp` cannot be replayed against unrelated internal services.
- Keep Staff-only administrative endpoints excluded from the public MCP server boundary.

### 6.2 AI Safety, Cost Budgets & Evaluation Pipeline
- **Pre-LLM ACLs:** Maintain the SQL-level `permitted` CTE pattern in [rag.py](file:///home/pushan/Projects/slush/apps/ai-service/app/rag.py) so unauthorized documents never enter the LLM context window.
- **Model Provider Abstraction:** Wrap OpenAI/Anthropic calls behind a router supporting primary + fallback models, per-tenant/per-user daily token budgets, and prompt-injection tests in CI.
- **Automated RAG Eval Suite:** Run CI evaluations on a curated golden dataset measuring:
  - **ACL Leakage Rate:** Must equal **`0%`** (Marketing volunteer / Attendee never receives Production/Lead/Staff chunks).
  - **Groundedness & Citation Accuracy:** `>= 95%` of policy claims cite an exact `document_version`.
  - **Write Confirmation Safety:** `100%` of write intents pause for explicit user confirmation (`requiresConfirmation: true`) before mutating state.

---

## 7. Security, GDPR & STRIDE Threat Mitigations

| Threat (STRIDE) | Attack Vector | Implemented & Production Control |
| :--- | :--- | :--- |
| **Spoofing** | Forged QR check-in or stolen OAuth code | Short-lived (`5` min) HMAC/Ed25519 signed opaque QR `{ jti, exp }`, single-use `checkin_tokens` lock, mandatory OAuth 2.1 PKCE `S256` |
| **Tampering** | Race condition double-booking last shift/meal slot | PostgreSQL `FOR UPDATE` row locks + deterministic `operational_areas` lock ordering + partial unique indexes + `Idempotency-Key` SHA-256 hash checks |
| **Repudiation** | Disputed Lead override or admin role change | Append-only `audit_logs` (DB role lacks `UPDATE`/`DELETE`) recording `correlation_id`, `actor_user_id`, `before_state`, `after_state`, and `reason` |
| **Information Disclosure** | Volunteer Lead reading dietary allergies or cross-team docs | `dietary_preferences` isolated from Lead roster APIs; `RbacGuard` `@ScopeParams` + pre-LLM SQL ACL filtering |
| **Denial of Service** | AI prompt flood starving event-day check-in | Nginx `limit_req` + Redis Tier 3 rate limits + `8s` circuit breaker isolating `ai-service` |
| **Elevation of Privilege** | Prompt injection invoking Lead/Staff tools | `apps/mcp-server` & `apps/ai-service` have zero DB write credentials and forward the user's own OAuth/JWT scopes to `apps/api` |

### 7.1 GDPR Operational Controls
- **Data Minimization:** Emergency contacts and dietary preferences are optional, purpose-scoped, and excluded from general team views and AI prompts.
- **Consent Ledger:** `consent_records` versions every policy acceptance (`policy_version`, `granted_at`, `withdrawn_at`).
- **Automated Retention & Erasure:** Scheduled worker processes `data_retention_records` post-event to anonymize PII (`users.email` -> `deleted-<uuid>@redacted.local`, clear `user_profiles`, purge `dietary_preferences`) while preserving anonymized aggregate counts and audit integrity.

---

## 8. Observability, SLOs, Load Testing & Disaster Recovery

### 8.1 Service Level Objectives (SLOs)

| Service / Flow | Availability SLO | Latency SLO | Correctness Invariant |
| :--- | :---: | :---: | :--- |
| **Tier 1 Check-In & Bookings** | `99.95%` | `P95 < 150 ms`, `P99 < 300 ms` | `0` overbookings, `0` $C_{\min}$ violations |
| **Tier 2 Schedules & Dashboards** | `99.9%` | `P95 < 250 ms` | Zero cross-team data leakage |
| **Remote MCP (`/mcp`)** | `99.9%` | `P95 < 400 ms` (non-AI tools) | `100%` OAuth `aud` & scope enforcement |
| **Tier 3 AI Assistant (`/ai/chat`)** | `99.5%` | `P95 < 2.5 s` | `0%` unconfirmed state mutations |

### 8.2 Pre-Event Load Testing (`k6`)
Expand [shift-meal-concurrency.js](file:///home/pushan/Projects/slush/infrastructure/k6/shift-meal-concurrency.js) to run against staging before every event:
1. **Login Burst:** `200` concurrent simulated volunteers (`POST /api/v1/auth/login`).
2. **Shift Browsing:** `300` concurrent VUs (`GET /api/v1/shifts/available`).
3. **Last-Slot Contention:** `100` concurrent VUs attempting to book the same 1-capacity shift and 1-capacity $C_{\min}$-constrained meal slot -> assert `booked_count <= capacity` and `0` coverage breaches.
4. **Check-In Burst:** `200` QR check-in requests/minute (`POST /api/v1/attendance/checkin`).
5. **MCP Search:** `100` concurrent Streamable HTTP requests (`POST /mcp`).

### 8.3 Backup, PITR & Disaster Recovery Runbook
- **Automated Backups:** Continuous PostgreSQL WAL archiving + encrypted daily base backups replicated cross-region (`RPO < 5 minutes`).
- **Restore Drill (`RTO < 30 minutes`):**
  1. Provision clean PostgreSQL instance from latest snapshot + WAL replay to target timestamp.
  2. Run schema/row-count integrity checks (`events`, `shifts`, `shift_assignments`, `meal_reservations`, `audit_logs`).
  3. Point staging PgBouncer to restored DB and run `@slush/api` smoke + concurrency tests.
  4. Document drill date, restore duration, and verified RPO/RTO in release sign-off before event week.
