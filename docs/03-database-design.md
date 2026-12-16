# Slush Operations & Intelligence Platform — Database Design Document

**Document ID:** `SLUSH-DB-003`  
**Version:** `1.0.0`  
**Status:** Approved Baseline for Implementation  
**Last Updated:** `2026-12-16`  
**Database Engine:** PostgreSQL 16 + `pgvector` + `pgcrypto` + `citext`  
**Parent Documents:** [01-prd.md](file:///home/pushan/Projects/slush/docs/01-prd.md), [02-system-architecture.md](file:///home/pushan/Projects/slush/docs/02-system-architecture.md)

---

## 1. Engine Standards & Design Conventions

1. **Primary Keys:** `uuid` generated via UUIDv7 (or `gen_random_uuid()` where monotonic ordering is handled by `created_at` / sequence columns).
2. **Timestamps:** All timestamps use `timestamptz` stored in UTC (`NOW()`).
3. **Case-Insensitive Text:** Emails and lookup slugs use `citext` or normalized lowercase constraints.
4. **Multi-Event Isolation:** Core operational tables carry `event_id` referencing `events(id)` so multiple event editions (e.g., Slush 2027) coexist cleanly without schema changes.
5. **Partial Unique Indexes for Cancellable Bookings:** Active bookings (`shift_assignments`, `meal_reservations`, `event_registrations`) enforce uniqueness **only across active statuses**, allowing safe re-booking after cancellation while preventing duplicate active reservations.
6. **Immutable Ledgers:** `audit_logs`, `volunteer_application_history`, and `ai_tool_executions` are append-only; application DB credentials lack `UPDATE`/`DELETE` privileges on `audit_logs`.
7. **Phase Tagging:** Every table notes `[P0]` (created and populated in 10-day sprint) or `[P1]` (schema-ready or added in extended roadmap).

### Required Extensions
```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;
```

---

## 2. Domain Entity-Relationship Diagrams

### 2.1 Identity, Organisation & Volunteer Lifecycle

```mermaid
erDiagram
    events ||--o{ teams : "contains"
    events ||--o{ user_role_assignments : "scopes"
    users ||--|| user_profiles : "has"
    users ||--o{ user_role_assignments : "holds"
    roles ||--o{ user_role_assignments : "grants"
    roles ||--o{ role_permissions : "maps"
    permissions ||--o{ role_permissions : "defines"

    teams ||--o{ team_leads : "led by"
    teams ||--o{ team_members : "assigns"
    teams ||--o{ operational_areas : "owns"
    teams ||--o{ onboarding_templates : "configures"

    users ||--o{ volunteer_applications : "submits"
    volunteer_applications ||--o{ volunteer_application_history : "audits"
    users ||--o| volunteer_profiles : "creates"
    onboarding_templates ||--o{ onboarding_tasks : "contains"
    onboarding_tasks ||--o{ onboarding_completions : "tracked in"
    users ||--o{ onboarding_completions : "completes"
```

### 2.2 Scheduling, Attendance, Meals & Events

```mermaid
erDiagram
    operational_areas ||--o{ shifts : "hosts"
    shift_templates ||--o{ shifts : "generates"
    shifts ||--o{ shift_requirements : "requires"
    shifts ||--o{ shift_assignments : "books"
    shift_assignments ||--o| shift_attendance : "records"
    shift_assignments ||--o{ shift_swap_requests : "swaps"
    users ||--o{ shift_assignments : "works"

    events ||--o{ meal_entitlements : "configures"
    meal_locations ||--o{ meal_periods : "serves"
    meal_periods ||--o{ meal_options : "offers"
    meal_periods ||--o{ meal_reservations : "reserves"
    meal_reservations ||--o| meal_attendance : "checks in"
    users ||--o{ meal_reservations : "books"
    users ||--o| dietary_preferences : "declares"

    volunteer_events ||--o{ event_eligibility : "restricts"
    volunteer_events ||--o{ event_registrations : "registers"
    volunteer_events ||--o{ event_waitlists : "queues"
    event_registrations ||--o| event_attendance : "records"
```

### 2.3 Knowledge, AI, Communications & Reliability

```mermaid
erDiagram
    documents ||--o{ document_versions : "versions"
    document_versions ||--o{ document_chunks : "embeds"
    users ||--o{ ai_conversations : "starts"
    ai_conversations ||--o{ ai_tool_executions : "invokes"

    announcements ||--o{ announcement_recipients : "targets"
    users ||--o{ notifications : "receives"
    operational_areas ||--o{ operational_issues : "logs"

    users ||--o{ consent_records : "grants"
    users ||--o{ audit_logs : "performs"
```

---

## 3. Relational Table Catalog

### 3.1 Identity, RBAC & OAuth 2.1

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `events` | `P0` | `id uuid PK`, `slug citext NOT NULL`, `name text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `timezone text NOT NULL DEFAULT 'Europe/Helsinki'`, `min_shift_rest_minutes int NOT NULL DEFAULT 30`, `shift_cancel_cutoff_hours int NOT NULL DEFAULT 24`, `meal_cancel_cutoff_hours int NOT NULL DEFAULT 2`, `status text NOT NULL`, `created_at timestamptz` | `UNIQUE(slug)`, `CHECK (ends_at > starts_at)` |
| `users` | `P0` | `id uuid PK`, `email citext NOT NULL`, `password_hash text NOT NULL`, `status text NOT NULL DEFAULT 'ACTIVE'`, `last_login_at timestamptz`, `created_at timestamptz`, `updated_at timestamptz` | `UNIQUE(email)`, `CHECK (status IN ('ACTIVE','SUSPENDED','DELETED'))` |
| `user_profiles` | `P0` | `user_id uuid PK FK -> users(id)`, `full_name text NOT NULL`, `phone text`, `country text`, `preferred_language text NOT NULL DEFAULT 'en'`, `avatar_url text`, `updated_at timestamptz` | `1:1` with `users` |
| `roles` | `P0` | `id uuid PK`, `code text NOT NULL`, `name text NOT NULL`, `description text` | `UNIQUE(code)` (`SUPER_ADMIN`, `SLUSH_STAFF`, `TEAM_LEAD`, `VOLUNTEER_LEAD`, `VOLUNTEER`, `ATTENDEE`, `AUDITOR`) |
| `permissions` | `P0` | `id uuid PK`, `code text NOT NULL`, `description text` | `UNIQUE(code)` |
| `role_permissions` | `P0` | `role_id uuid FK -> roles(id)`, `permission_id uuid FK -> permissions(id)` | `PK(role_id, permission_id)` |
| `user_role_assignments` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `role_id uuid NOT NULL FK -> roles(id)`, `event_id uuid NOT NULL FK -> events(id)`, `team_id uuid FK -> teams(id)`, `operational_area_id uuid FK -> operational_areas(id)`, `granted_by uuid FK -> users(id)`, `created_at timestamptz` | `UNIQUE(user_id, role_id, event_id, COALESCE(team_id,'00000000-0000-0000-0000-000000000000'), COALESCE(operational_area_id,'00000000-0000-0000-0000-000000000000'))`, `INDEX(user_id, event_id)` |
| `delegated_access_grants` | `P1` | `id uuid PK`, `event_id uuid FK -> events(id)`, `grantor_user_id uuid FK -> users(id)`, `grantee_user_id uuid FK -> users(id)`, `role_id uuid FK -> roles(id)`, `team_id uuid FK -> teams(id)`, `operational_area_id uuid FK -> operational_areas(id)`, `reason text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `revoked_at timestamptz` | `CHECK (ends_at > starts_at)`, `INDEX(grantee_user_id, starts_at, ends_at)` |
| `oauth_clients` | `P0` | `id uuid PK`, `client_id text NOT NULL`, `client_name text NOT NULL`, `redirect_uris text[] NOT NULL`, `grant_types text[] NOT NULL`, `allowed_scopes text[] NOT NULL`, `is_public boolean NOT NULL DEFAULT true`, `client_secret_hash text`, `created_at timestamptz` | `UNIQUE(client_id)` |
| `oauth_tokens` | `P0` | `id uuid PK`, `token_hash text NOT NULL`, `token_type text NOT NULL`, `client_id text NOT NULL`, `user_id uuid NOT NULL FK -> users(id)`, `resource_uri text NOT NULL`, `scopes text[] NOT NULL`, `code_challenge text`, `expires_at timestamptz NOT NULL`, `revoked_at timestamptz`, `created_at timestamptz` | `UNIQUE(token_hash)`, `INDEX(user_id, expires_at)` |

### 3.2 Organisation & Teams

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `teams` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `slug text NOT NULL`, `name text NOT NULL`, `description text`, `created_at timestamptz` | `UNIQUE(event_id, slug)` |
| `team_leads` | `P0` | `id uuid PK`, `team_id uuid NOT NULL FK -> teams(id)`, `user_id uuid NOT NULL FK -> users(id)`, `is_primary boolean NOT NULL DEFAULT false`, `created_at timestamptz` | `UNIQUE(team_id, user_id)` |
| `team_members` | `P0` | `id uuid PK`, `team_id uuid NOT NULL FK -> teams(id)`, `user_id uuid NOT NULL FK -> users(id)`, `status text NOT NULL DEFAULT 'ACTIVE'`, `assigned_at timestamptz NOT NULL`, `assigned_by uuid FK -> users(id)` | `UNIQUE(team_id, user_id)` |
| `operational_areas` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `team_id uuid NOT NULL FK -> teams(id)`, `lead_user_id uuid FK -> users(id)`, `name text NOT NULL`, `location_name text NOT NULL`, `min_coverage int NOT NULL DEFAULT 1`, `description text`, `created_at timestamptz` | `UNIQUE(team_id, name)`, `CHECK (min_coverage >= 0)`, `INDEX(lead_user_id)` |

### 3.3 Volunteer Lifecycle, Onboarding & Training

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `volunteer_applications` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `user_id uuid NOT NULL FK -> users(id)`, `preferred_team_ids uuid[]`, `preferred_roles text[]`, `skills text[]`, `experience_summary text`, `availability_notes text`, `emergency_contact_name text`, `emergency_contact_phone text`, `status text NOT NULL`, `assigned_team_id uuid FK -> teams(id)`, `reviewed_by uuid FK -> users(id)`, `submitted_at timestamptz`, `decided_at timestamptz`, `created_at timestamptz`, `updated_at timestamptz` | `UNIQUE(event_id, user_id)`, `CHECK (status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','ACCEPTED','WAITLISTED','REJECTED','ONBOARDED'))`, `INDEX(event_id, status)` |
| `volunteer_application_history` | `P0` | `id uuid PK`, `application_id uuid NOT NULL FK -> volunteer_applications(id)`, `from_status text`, `to_status text NOT NULL`, `actor_user_id uuid NOT NULL FK -> users(id)`, `reason text`, `created_at timestamptz NOT NULL DEFAULT NOW()` | `INDEX(application_id, created_at)` |
| `volunteer_profiles` | `P0` | `user_id uuid PK FK -> users(id)`, `event_id uuid NOT NULL FK -> events(id)`, `badge_code text NOT NULL`, `onboarding_completed_at timestamptz`, `tshirt_size text`, `notes text`, `created_at timestamptz`, `updated_at timestamptz` | `UNIQUE(event_id, badge_code)` |
| `onboarding_templates` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `team_id uuid FK -> teams(id)`, `name text NOT NULL`, `is_active boolean NOT NULL DEFAULT true`, `created_at timestamptz` | `NULL team_id` = global volunteer onboarding template; `INDEX(event_id, team_id)` |
| `onboarding_tasks` | `P0` | `id uuid PK`, `template_id uuid NOT NULL FK -> onboarding_templates(id)`, `code text NOT NULL`, `title text NOT NULL`, `description text`, `task_type text NOT NULL`, `document_id uuid FK -> documents(id)`, `is_required boolean NOT NULL DEFAULT true`, `blocks_shift_booking boolean NOT NULL DEFAULT true`, `sort_order int NOT NULL` | `UNIQUE(template_id, code)`, `CHECK (task_type IN ('PROFILE_CONFIRM','DOCUMENT_ACK','AVAILABILITY_CONFIRM','ORIENTATION','SAFETY_ACK'))` |
| `onboarding_completions` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `task_id uuid NOT NULL FK -> onboarding_tasks(id)`, `acknowledged_document_version_id uuid FK -> document_versions(id)`, `status text NOT NULL`, `completed_at timestamptz` | `UNIQUE(user_id, task_id)`, `CHECK (status IN ('PENDING','COMPLETED'))` |
| `training_modules` | `P1` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `team_id uuid FK -> teams(id)`, `title text NOT NULL`, `content_url text`, `is_mandatory boolean NOT NULL DEFAULT false`, `created_at timestamptz` | `INDEX(event_id, team_id)` |
| `training_completions` | `P1` | `id uuid PK`, `module_id uuid NOT NULL FK -> training_modules(id)`, `user_id uuid NOT NULL FK -> users(id)`, `score int`, `completed_at timestamptz NOT NULL` | `UNIQUE(module_id, user_id)` |

### 3.4 Shift Management & QR Attendance

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `shift_templates` | `P0` | `id uuid PK`, `operational_area_id uuid NOT NULL FK -> operational_areas(id)`, `title text NOT NULL`, `default_capacity int NOT NULL`, `requires_onboarding boolean NOT NULL DEFAULT true`, `description text` | `CHECK (default_capacity > 0)` |
| `shifts` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `team_id uuid NOT NULL FK -> teams(id)`, `operational_area_id uuid NOT NULL FK -> operational_areas(id)`, `template_id uuid FK -> shift_templates(id)`, `lead_user_id uuid FK -> users(id)`, `title text NOT NULL`, `location_detail text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `capacity int NOT NULL`, `booked_count int NOT NULL DEFAULT 0`, `min_coverage_override int`, `requires_onboarding boolean NOT NULL DEFAULT true`, `status text NOT NULL`, `created_at timestamptz`, `updated_at timestamptz` | `CHECK (ends_at > starts_at)`, `CHECK (capacity > 0)`, `CHECK (booked_count >= 0 AND booked_count <= capacity)`, `CHECK (status IN ('DRAFT','PUBLISHED','OPEN','FULL','IN_PROGRESS','COMPLETED','CANCELLED'))`, `INDEX(event_id, team_id, starts_at)` |
| `shift_requirements` | `P0` | `id uuid PK`, `shift_id uuid NOT NULL FK -> shifts(id)`, `required_training_module_id uuid FK -> training_modules(id)`, `required_skill text`, `min_experience_level text` | `INDEX(shift_id)` |
| `shift_assignments` | `P0` | `id uuid PK`, `shift_id uuid NOT NULL FK -> shifts(id)`, `user_id uuid NOT NULL FK -> users(id)`, `status text NOT NULL`, `assigned_by uuid FK -> users(id)`, `is_override boolean NOT NULL DEFAULT false`, `override_reason text`, `booked_at timestamptz NOT NULL DEFAULT NOW()`, `confirmed_at timestamptz`, `cancelled_at timestamptz`, `cancellation_reason text` | `CHECK (status IN ('BOOKED','CONFIRMED','CHECKED_IN','COMPLETED','CANCELLED','NO_SHOW','EXCUSED_ABSENCE','REASSIGNED'))`, Partial Unique: `uq_shift_assignments_active (shift_id, user_id) WHERE status IN ('BOOKED','CONFIRMED','CHECKED_IN','COMPLETED')`, `INDEX(user_id, status)` |
| `shift_swap_requests` | `P1` | `id uuid PK`, `assignment_id uuid NOT NULL FK -> shift_assignments(id)`, `requester_user_id uuid NOT NULL FK -> users(id)`, `target_user_id uuid FK -> users(id)`, `reason text NOT NULL`, `status text NOT NULL`, `reviewed_by uuid FK -> users(id)`, `reviewed_at timestamptz`, `created_at timestamptz` | `CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED'))`, `INDEX(status, created_at)` |
| `shift_attendance` | `P0` | `id uuid PK`, `assignment_id uuid NOT NULL UNIQUE FK -> shift_assignments(id)`, `shift_id uuid NOT NULL FK -> shifts(id)`, `user_id uuid NOT NULL FK -> users(id)`, `checked_in_at timestamptz`, `checked_in_by uuid FK -> users(id)`, `method text NOT NULL`, `checked_out_at timestamptz`, `notes text` | `CHECK (method IN ('QR','MANUAL_LIST'))`, `INDEX(shift_id, user_id)` |
| `checkin_tokens` | `P0` | `jti uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `event_id uuid NOT NULL FK -> events(id)`, `expires_at timestamptz NOT NULL`, `consumed_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT NOW()` | Zero PII stored in token payload; `INDEX(user_id, expires_at)` |

### 3.5 Meal Management & Dietary Privacy

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `meal_entitlements` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `role_code text NOT NULL`, `service_date date NOT NULL`, `max_lunch_per_day int NOT NULL DEFAULT 1`, `max_dinner_per_day int NOT NULL DEFAULT 1`, `is_active boolean NOT NULL DEFAULT true` | `UNIQUE(event_id, role_code, service_date)` |
| `meal_locations` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `name text NOT NULL`, `venue_zone text NOT NULL`, `description text` | `UNIQUE(event_id, name)` |
| `meal_periods` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `location_id uuid NOT NULL FK -> meal_locations(id)`, `meal_type text NOT NULL`, `service_date date NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `capacity int NOT NULL`, `booked_count int NOT NULL DEFAULT 0`, `booking_deadline timestamptz NOT NULL`, `status text NOT NULL DEFAULT 'OPEN'` | `CHECK (meal_type IN ('LUNCH','DINNER'))`, `CHECK (ends_at > starts_at)`, `CHECK (booked_count >= 0 AND booked_count <= capacity)`, `INDEX(event_id, service_date, meal_type, starts_at)` |
| `meal_options` | `P0` | `id uuid PK`, `meal_period_id uuid NOT NULL FK -> meal_periods(id)`, `label text NOT NULL`, `dietary_tags text[] NOT NULL DEFAULT '{}'`, `estimated_portions int` | `INDEX(meal_period_id)` |
| `meal_reservations` | `P0` | `id uuid PK`, `meal_period_id uuid NOT NULL FK -> meal_periods(id)`, `meal_option_id uuid FK -> meal_options(id)`, `user_id uuid NOT NULL FK -> users(id)`, `status text NOT NULL`, `is_coverage_override boolean NOT NULL DEFAULT false`, `override_by uuid FK -> users(id)`, `override_reason text`, `reserved_at timestamptz NOT NULL DEFAULT NOW()`, `cancelled_at timestamptz` | `CHECK (status IN ('CONFIRMED','CHECKED_IN','CANCELLED','NO_SHOW'))`, Partial Unique: `uq_meal_reservations_active (meal_period_id, user_id) WHERE status IN ('CONFIRMED','CHECKED_IN')`, `INDEX(user_id, status)` |
| `meal_attendance` | `P1` | `id uuid PK`, `reservation_id uuid NOT NULL UNIQUE FK -> meal_reservations(id)`, `checked_in_at timestamptz NOT NULL`, `checked_in_by uuid FK -> users(id)` | `INDEX(checked_in_at)` |
| `dietary_preferences` | `P0` | `user_id uuid PK FK -> users(id)`, `diet_category text NOT NULL DEFAULT 'STANDARD'`, `allergies text[] NOT NULL DEFAULT '{}'`, `notes text`, `updated_at timestamptz` | Restricted access: omitted from Lead roster endpoints; aggregated only for Catering/Staff |

### 3.6 Volunteer Events & Community Activities

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `volunteer_events` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `title text NOT NULL`, `category text NOT NULL`, `description text`, `location text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `capacity int NOT NULL`, `registered_count int NOT NULL DEFAULT 0`, `registration_deadline timestamptz NOT NULL`, `waitlist_enabled boolean NOT NULL DEFAULT true`, `qr_checkin_enabled boolean NOT NULL DEFAULT true`, `status text NOT NULL DEFAULT 'OPEN'`, `created_by uuid FK -> users(id)` | `CHECK (ends_at > starts_at)`, `CHECK (registered_count >= 0 AND registered_count <= capacity)`, `INDEX(event_id, starts_at)` |
| `event_eligibility` | `P0` | `id uuid PK`, `volunteer_event_id uuid NOT NULL FK -> volunteer_events(id)`, `team_id uuid FK -> teams(id)`, `role_code text`, `min_application_status text NOT NULL DEFAULT 'ACCEPTED'` | `INDEX(volunteer_event_id)` |
| `event_registrations` | `P0` | `id uuid PK`, `volunteer_event_id uuid NOT NULL FK -> volunteer_events(id)`, `user_id uuid NOT NULL FK -> users(id)`, `status text NOT NULL`, `registered_at timestamptz NOT NULL DEFAULT NOW()`, `cancelled_at timestamptz` | `CHECK (status IN ('REGISTERED','CHECKED_IN','CANCELLED','NO_SHOW'))`, Partial Unique: `uq_event_registrations_active (volunteer_event_id, user_id) WHERE status IN ('REGISTERED','CHECKED_IN')` |
| `event_waitlists` | `P1` | `id uuid PK`, `volunteer_event_id uuid NOT NULL FK -> volunteer_events(id)`, `user_id uuid NOT NULL FK -> users(id)`, `position_seq bigserial`, `status text NOT NULL`, `created_at timestamptz` | `UNIQUE(volunteer_event_id, user_id)` |
| `event_attendance` | `P0` | `id uuid PK`, `registration_id uuid NOT NULL UNIQUE FK -> event_registrations(id)`, `checked_in_at timestamptz NOT NULL`, `checked_in_by uuid FK -> users(id)` | `INDEX(checked_in_at)` |

### 3.7 Communication, Operations, Knowledge & AI

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `announcements` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `channel_type text NOT NULL`, `target_team_id uuid FK -> teams(id)`, `target_shift_id uuid FK -> shifts(id)`, `target_event_id uuid FK -> volunteer_events(id)`, `priority text NOT NULL DEFAULT 'NORMAL'`, `requires_acknowledgement boolean NOT NULL DEFAULT false`, `title text NOT NULL`, `body text NOT NULL`, `published_by uuid NOT NULL FK -> users(id)`, `scheduled_for timestamptz`, `published_at timestamptz`, `expires_at timestamptz` | `CHECK (channel_type IN ('GLOBAL','TEAM','LEAD','SHIFT','EVENT','EMERGENCY'))`, `CHECK (priority IN ('NORMAL','HIGH','URGENT'))`, `INDEX(event_id, channel_type, published_at)` |
| `announcement_recipients` | `P0` | `announcement_id uuid NOT NULL FK -> announcements(id)`, `user_id uuid NOT NULL FK -> users(id)`, `delivered_at timestamptz`, `read_at timestamptz`, `acknowledged_at timestamptz` | `PK(announcement_id, user_id)`, `INDEX(user_id, acknowledged_at)` |
| `notifications` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `channel text NOT NULL`, `category text NOT NULL`, `title text NOT NULL`, `body text NOT NULL`, `reference_type text`, `reference_id uuid`, `status text NOT NULL`, `read_at timestamptz`, `sent_at timestamptz`, `created_at timestamptz` | `CHECK (channel IN ('IN_APP','EMAIL','WEB_PUSH'))`, `INDEX(user_id, read_at, created_at)` |
| `operational_issues` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `operational_area_id uuid FK -> operational_areas(id)`, `shift_id uuid FK -> shifts(id)`, `reported_by uuid NOT NULL FK -> users(id)`, `assigned_to uuid FK -> users(id)`, `severity text NOT NULL`, `title text NOT NULL`, `description text NOT NULL`, `status text NOT NULL`, `escalated_at timestamptz`, `resolved_at timestamptz`, `created_at timestamptz` | `CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL'))`, `CHECK (status IN ('OPEN','ACKNOWLEDGED','ESCALATED','RESOLVED'))`, `INDEX(event_id, status, severity)` |
| `documents` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `collection text NOT NULL`, `team_id uuid FK -> teams(id)`, `visibility text NOT NULL`, `title text NOT NULL`, `source_url text`, `current_version_id uuid`, `created_at timestamptz` | `CHECK (visibility IN ('PUBLIC','VOLUNTEER_GLOBAL','TEAM_SCOPED','LEAD_ONLY','STAFF_ONLY'))`, `INDEX(event_id, visibility, team_id)` |
| `document_versions` | `P0` | `id uuid PK`, `document_id uuid NOT NULL FK -> documents(id)`, `version_number int NOT NULL`, `content_markdown text NOT NULL`, `effective_from timestamptz NOT NULL`, `effective_until timestamptz`, `published_by uuid FK -> users(id)`, `created_at timestamptz` | `UNIQUE(document_id, version_number)` |
| `document_chunks` | `P0` | `id uuid PK`, `document_id uuid NOT NULL FK -> documents(id)`, `document_version_id uuid NOT NULL FK -> document_versions(id)`, `chunk_index int NOT NULL`, `section_heading text`, `content text NOT NULL`, `content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED`, `embedding vector(1536) NOT NULL`, `created_at timestamptz` | `UNIQUE(document_version_id, chunk_index)`, `GIN(content_tsv)`, `HNSW (embedding vector_cosine_ops)` |
| `ai_conversations` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `event_id uuid NOT NULL FK -> events(id)`, `profile_type text NOT NULL`, `title text`, `created_at timestamptz`, `updated_at timestamptz` | `INDEX(user_id, created_at)` |
| `ai_tool_executions` | `P0` | `id uuid PK`, `conversation_id uuid FK -> ai_conversations(id)`, `user_id uuid NOT NULL FK -> users(id)`, `channel text NOT NULL`, `tool_name text NOT NULL`, `correlation_id uuid NOT NULL`, `duration_ms int NOT NULL`, `outcome text NOT NULL`, `error_code text`, `created_at timestamptz NOT NULL DEFAULT NOW()` | Never logs raw secrets or PII payloads; `INDEX(user_id, created_at)` |

### 3.8 Public Catalog & Attendee Sandbox (Supporting Public & Attendee MCP Tools)

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `public_sessions` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `title text NOT NULL`, `stage_name text NOT NULL`, `track text NOT NULL`, `description text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `search_tsv tsvector` | `GIN(search_tsv)`, `INDEX(event_id, starts_at)` |
| `speakers` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `full_name text NOT NULL`, `role_title text NOT NULL`, `company_name text NOT NULL`, `bio text`, `topics text[]` | `INDEX(event_id, full_name)` |
| `companies` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `name text NOT NULL`, `category text NOT NULL`, `stage text`, `country text`, `booth_location text`, `description text` | `INDEX(event_id, category, name)` |
| `attendee_agenda_items` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `session_id uuid NOT NULL FK -> public_sessions(id)`, `created_at timestamptz` | `UNIQUE(user_id, session_id)` |
| `meeting_requests` | `P0` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `requester_user_id uuid NOT NULL FK -> users(id)`, `target_company_id uuid FK -> companies(id)`, `target_label text NOT NULL`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `location text`, `status text NOT NULL`, `created_at timestamptz` | `CHECK (status IN ('PROPOSED','CONFIRMED','DECLINED','CANCELLED'))`, `INDEX(requester_user_id, starts_at)` |

### 3.9 Reliability, Audit, Governance & Analytics

| Table | Phase | Columns & Types | Constraints & Indexes |
| :--- | :---: | :--- | :--- |
| `audit_logs` | `P0` | `id bigserial PK`, `correlation_id uuid NOT NULL`, `actor_user_id uuid FK -> users(id)`, `channel text NOT NULL`, `action text NOT NULL`, `resource_type text NOT NULL`, `resource_id text NOT NULL`, `before_state jsonb`, `after_state jsonb`, `reason text`, `ip_hash text`, `created_at timestamptz NOT NULL DEFAULT NOW()` | Append-only; `INDEX(resource_type, resource_id, created_at)`, `INDEX(actor_user_id, created_at)` |
| `idempotency_records` | `P0` | `id uuid PK`, `actor_user_id uuid NOT NULL FK -> users(id)`, `endpoint text NOT NULL`, `idempotency_key text NOT NULL`, `request_hash text NOT NULL`, `status text NOT NULL`, `response_status int`, `response_body jsonb`, `expires_at timestamptz NOT NULL`, `created_at timestamptz NOT NULL DEFAULT NOW()` | `UNIQUE(actor_user_id, endpoint, idempotency_key)`, `CHECK (status IN ('IN_PROGRESS','COMPLETED'))` |
| `outbox_events` | `P0` | `id bigserial PK`, `event_type text NOT NULL`, `aggregate_type text NOT NULL`, `aggregate_id uuid NOT NULL`, `correlation_id uuid NOT NULL`, `payload jsonb NOT NULL`, `status text NOT NULL DEFAULT 'PENDING'`, `attempts int NOT NULL DEFAULT 0`, `next_attempt_at timestamptz NOT NULL DEFAULT NOW()`, `last_error text`, `processed_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT NOW()` | `CHECK (status IN ('PENDING','PROCESSING','DELIVERED','DEAD_LETTER'))`, `INDEX(status, next_attempt_at) WHERE status IN ('PENDING','PROCESSING')` |
| `integration_logs` | `P0` | `id uuid PK`, `direction text NOT NULL`, `integration_name text NOT NULL`, `correlation_id uuid NOT NULL`, `status_code int`, `duration_ms int NOT NULL`, `error_summary text`, `created_at timestamptz NOT NULL DEFAULT NOW()` | `INDEX(integration_name, created_at)` |
| `consent_records` | `P0` | `id uuid PK`, `user_id uuid NOT NULL FK -> users(id)`, `purpose text NOT NULL`, `policy_version text NOT NULL`, `granted boolean NOT NULL`, `granted_at timestamptz NOT NULL DEFAULT NOW()`, `withdrawn_at timestamptz` | `INDEX(user_id, purpose)` |
| `data_retention_records` | `P1` | `id uuid PK`, `entity_type text NOT NULL`, `entity_id uuid NOT NULL`, `retention_until timestamptz NOT NULL`, `action text NOT NULL`, `executed_at timestamptz` | `INDEX(retention_until) WHERE executed_at IS NULL` |
| `analytics_daily_snapshots` | `P1` | `id uuid PK`, `event_id uuid NOT NULL FK -> events(id)`, `snapshot_date date NOT NULL`, `team_id uuid FK -> teams(id)`, `metrics jsonb NOT NULL`, `computed_at timestamptz NOT NULL` | `UNIQUE(event_id, snapshot_date, COALESCE(team_id,'00000000-0000-0000-0000-000000000000'))` |

---

## 4. Transactional Invariants & Concurrency Control Algorithms

### 4.1 Atomic Shift Booking Transaction

Guarantees zero overbooking, zero overlapping assignments, rest-interval compliance, and mandatory onboarding gating even under 100+ simultaneous booking attempts.

```sql
BEGIN;

-- 1. Idempotency claim (abort or replay if duplicate key)
--    INSERT INTO idempotency_records (...) ON CONFLICT DO NOTHING ...

-- 2. Lock target shift row exclusively
SELECT id, event_id, team_id, starts_at, ends_at, capacity, booked_count,
       requires_onboarding, status
FROM shifts
WHERE id = $shift_id
FOR UPDATE;

-- 3. Validate shift state & capacity
--    Assert status = 'OPEN' AND booked_count < capacity

-- 4. Validate volunteer eligibility & onboarding gate
--    Assert volunteer_applications.status IN ('ACCEPTED', 'ONBOARDED')
--    If requires_onboarding = true:
--      Assert zero incomplete tasks where is_required = true AND blocks_shift_booking = true

-- 5. Lock volunteer's existing active assignments to prevent concurrent overlap race
SELECT sa.id, s.starts_at, s.ends_at
FROM shift_assignments sa
JOIN shifts s ON s.id = sa.shift_id
WHERE sa.user_id = $user_id
  AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
FOR UPDATE OF sa;
--    Assert for every existing assignment:
--    (new_ends_at + rest_interval <= existing_starts_at)
--    OR (new_starts_at >= existing_ends_at + rest_interval)

-- 6. Insert assignment & increment shift counter atomically
INSERT INTO shift_assignments (id, shift_id, user_id, status, booked_at)
VALUES ($assignment_id, $shift_id, $user_id, 'BOOKED', NOW());

UPDATE shifts
SET booked_count = booked_count + 1,
    status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
    updated_at = NOW()
WHERE id = $shift_id;

-- 7. Write immutable audit + transactional outbox event + complete idempotency record
INSERT INTO audit_logs (...) VALUES (...);
INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
VALUES ('ShiftBooked', 'shift_assignment', $assignment_id, $corr_id, $payload);

COMMIT;
```

### 4.2 Shift-Aware Meal Reservation & Coverage Guard Transaction

Guarantees two volunteers at the same operational post cannot concurrently reserve overlapping meal slots if doing so would drop active post staffing below $C_{\min}$ (`operational_areas.min_coverage`).

**Lock Ordering Invariant (Deadlock Prevention):** Always acquire row locks in strict order: `meal_periods` -> `operational_areas` (ordered by `id ASC`) -> `shifts` (ordered by `id ASC`).

```sql
BEGIN;

-- 1. Lock target meal period
SELECT id, event_id, meal_type, service_date, starts_at, ends_at,
       capacity, booked_count, booking_deadline, status
FROM meal_periods
WHERE id = $meal_period_id
FOR UPDATE;
--    Assert status = 'OPEN', NOW() <= booking_deadline, booked_count < capacity

-- 2. Verify daily meal entitlement & no existing active meal of same type/date
SELECT COUNT(*)
FROM meal_reservations mr
JOIN meal_periods mp ON mp.id = mr.meal_period_id
WHERE mr.user_id = $user_id
  AND mp.event_id = $event_id
  AND mp.service_date = $service_date
  AND mp.meal_type = $meal_type
  AND mr.status IN ('CONFIRMED', 'CHECKED_IN');
--    Assert count < entitlement.max_per_day

-- 3. Identify active shifts for this volunteer overlapping the meal window
SELECT DISTINCT s.operational_area_id, s.id AS shift_id
FROM shift_assignments sa
JOIN shifts s ON s.id = sa.shift_id
WHERE sa.user_id = $user_id
  AND sa.status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN')
  AND s.starts_at < $meal_ends_at
  AND s.ends_at > $meal_starts_at
ORDER BY s.operational_area_id ASC, s.id ASC;

-- 4. Lock affected operational_areas in deterministic order to serialize coverage checks
SELECT id, name, min_coverage
FROM operational_areas
WHERE id = ANY($affected_area_ids)
ORDER BY id ASC
FOR UPDATE;

-- 5. For each affected shift/area overlapping the meal window:
--    active_on_shift = COUNT of active shift_assignments on shifts in that area overlapping [meal_starts_at, meal_ends_at]
--    already_on_meal = COUNT of distinct users in that active set with CONFIRMED/CHECKED_IN meal_reservations overlapping [meal_starts_at, meal_ends_at]
--    remaining_after_booking = active_on_shift - already_on_meal - 1
--    If remaining_after_booking < min_coverage AND NOT $is_authorized_lead_override:
--        ROLLBACK and return HTTP 409 MEAL_COVERAGE_CONFLICT with safe alternative meal_periods

-- 6. Insert meal reservation, update booked_count, record audit + outbox
INSERT INTO meal_reservations (...) VALUES (...);
UPDATE meal_periods SET booked_count = booked_count + 1 WHERE id = $meal_period_id;
INSERT INTO audit_logs (...) VALUES (...);
INSERT INTO outbox_events (event_type, ...) VALUES ('MealBooked', ...);

COMMIT;
```

### 4.3 Transactional Shift Cancellation & FIFO Waitlist Promotion (`[P1]`)

1. Lock `shifts` row `FOR UPDATE`, then lock the user's `shift_assignments` row.
2. Verify cancellation cutoff (`NOW() <= starts_at - interval 'shift_cancel_cutoff_hours'`) unless Lead override.
3. Mark assignment `CANCELLED`, decrement `booked_count`, and reopen shift (`status = 'OPEN'`) if previously `FULL`.
4. Query oldest eligible waitlisted volunteer (`ORDER BY waitlist_position ASC LIMIT 1 FOR UPDATE SKIP LOCKED`), promote to `BOOKED`, increment `booked_count`, emit `ShiftCancelled` + `ShiftWaitlistPromoted` into `outbox_events`.

---

## 5. Hybrid RAG Retrieval Query & Access Control Pattern

All vector + full-text queries execute inside `KnowledgeModule` / `apps/ai-service` using **pre-retrieval ACL filtering** so unauthorized chunks are mathematically excluded prior to RRF scoring:

```sql
WITH permitted_versions AS (
    SELECT d.id AS document_id, dv.id AS version_id, d.title, d.collection, dv.version_number
    FROM documents d
    JOIN document_versions dv ON dv.id = d.current_version_id
    WHERE d.event_id = $event_id
      AND dv.effective_from <= NOW()
      AND (dv.effective_until IS NULL OR dv.effective_until >= NOW())
      AND (
           d.visibility = 'PUBLIC'
        OR ($is_volunteer AND d.visibility = 'VOLUNTEER_GLOBAL')
        OR (d.visibility = 'TEAM_SCOPED' AND d.team_id = ANY($user_team_ids))
        OR ($is_lead AND d.visibility = 'LEAD_ONLY' AND (d.team_id IS NULL OR d.team_id = ANY($lead_team_ids)))
        OR ($is_staff AND d.visibility = 'STAFF_ONLY')
      )
),
semantic AS (
    SELECT dc.id, ROW_NUMBER() OVER (ORDER BY dc.embedding <=> $query_embedding) AS rank_vec
    FROM document_chunks dc
    JOIN permitted_versions pv ON pv.version_id = dc.document_version_id
    ORDER BY dc.embedding <=> $query_embedding
    LIMIT 20
),
lexical AS (
    SELECT dc.id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(dc.content_tsv, websearch_to_tsquery('english', $query_text)) DESC) AS rank_fts
    FROM document_chunks dc
    JOIN permitted_versions pv ON pv.version_id = dc.document_version_id
    WHERE dc.content_tsv @@ websearch_to_tsquery('english', $query_text)
    LIMIT 20
)
SELECT dc.id, pv.title, pv.version_number, dc.section_heading, dc.content,
       COALESCE(1.0 / (60 + s.rank_vec), 0.0) + COALESCE(1.0 / (60 + l.rank_fts), 0.0) AS rrf_score
FROM document_chunks dc
JOIN permitted_versions pv ON pv.version_id = dc.document_version_id
LEFT JOIN semantic s ON s.id = dc.id
LEFT JOIN lexical l ON l.id = dc.id
WHERE s.id IS NOT NULL OR l.id IS NOT NULL
ORDER BY rrf_score DESC
LIMIT 6;
```

---

## 6. Indexing, Privacy, Retention & Backup Strategy

1. **Vector Index Tuning:** `document_chunks.embedding` uses `HNSW (m = 16, ef_construction = 64)` with cosine similarity (`vector_cosine_ops`) for sub-20 ms semantic lookups without needing `ivfflat` training steps on small seed sets.
2. **PII & Dietary Isolation:** `dietary_preferences` and `volunteer_applications.emergency_contact_*` are never joined into Volunteer Lead roster queries or AI retrieval prompts.
3. **GDPR Erasure Workflow (`[P1]`):** Upon retention expiry or deletion request, PII fields (`users.email` anonymized to `deleted-<uuid>@redacted.local`, `user_profiles` cleared, `dietary_preferences` purged) while preserving referential integrity and anonymized `audit_logs` counts.
4. **Migration & Backup Safety:**
   - Migrations are strictly forward-only versioned SQL scripts reviewed in PRs; automatic schema sync is disabled in staging/production.
   - Daily `pg_dump` compressed + encrypted backups (prototype) evolving to WAL-based PITR and read replicas (production), with quarterly/pre-event restore drills documented in `infrastructure/deployment/`.
