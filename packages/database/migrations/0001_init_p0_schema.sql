-- Slush Operations & Intelligence Platform
-- Migration 0001: Initial P0 + P1-Ready Schema (PostgreSQL 16 + pgvector)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- 1. IDENTITY, RBAC & OAUTH 2.1
-- ============================================================================

CREATE TABLE events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug citext NOT NULL UNIQUE,
    name text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    timezone text NOT NULL DEFAULT 'Europe/Helsinki',
    min_shift_rest_minutes int NOT NULL DEFAULT 30,
    shift_cancel_cutoff_hours int NOT NULL DEFAULT 24,
    meal_cancel_cutoff_hours int NOT NULL DEFAULT 2,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email citext NOT NULL UNIQUE,
    password_hash text NOT NULL,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE user_profiles (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    full_name text NOT NULL,
    phone text,
    country text,
    preferred_language text NOT NULL DEFAULT 'en',
    avatar_url text,
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    description text
);

CREATE TABLE permissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    description text
);

CREATE TABLE role_permissions (
    role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE oauth_clients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id text NOT NULL UNIQUE,
    client_name text NOT NULL,
    redirect_uris text[] NOT NULL,
    grant_types text[] NOT NULL,
    allowed_scopes text[] NOT NULL,
    is_public boolean NOT NULL DEFAULT true,
    client_secret_hash text,
    created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE oauth_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash text NOT NULL UNIQUE,
    token_type text NOT NULL CHECK (token_type IN ('AUTH_CODE', 'ACCESS', 'REFRESH')),
    client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    resource_uri text NOT NULL,
    scopes text[] NOT NULL,
    code_challenge text,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_oauth_tokens_user_exp ON oauth_tokens (user_id, expires_at);

-- ============================================================================
-- 2. ORGANISATION & TEAMS
-- ============================================================================

CREATE TABLE teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    slug text NOT NULL,
    name text NOT NULL,
    description text,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, slug)
);

CREATE TABLE team_leads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_primary boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (team_id, user_id)
);

CREATE TABLE team_members (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    assigned_at timestamptz NOT NULL DEFAULT NOW(),
    assigned_by uuid REFERENCES users(id),
    UNIQUE (team_id, user_id)
);

CREATE TABLE operational_areas (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    lead_user_id uuid REFERENCES users(id),
    name text NOT NULL,
    location_name text NOT NULL,
    min_coverage int NOT NULL DEFAULT 1 CHECK (min_coverage >= 0),
    description text,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (team_id, name)
);
CREATE INDEX idx_operational_areas_lead ON operational_areas (lead_user_id);

CREATE TABLE user_role_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    operational_area_id uuid REFERENCES operational_areas(id) ON DELETE CASCADE,
    granted_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_user_role_assignments_scope ON user_role_assignments (
    user_id,
    role_id,
    event_id,
    COALESCE(team_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(operational_area_id, '00000000-0000-0000-0000-000000000000'::uuid)
);
CREATE INDEX idx_user_role_assignments_user_event ON user_role_assignments (user_id, event_id);

CREATE TABLE delegated_access_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    grantor_user_id uuid NOT NULL REFERENCES users(id),
    grantee_user_id uuid NOT NULL REFERENCES users(id),
    role_id uuid NOT NULL REFERENCES roles(id),
    team_id uuid REFERENCES teams(id),
    operational_area_id uuid REFERENCES operational_areas(id),
    reason text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);
CREATE INDEX idx_delegated_access_grantee ON delegated_access_grants (grantee_user_id, starts_at, ends_at);

-- ============================================================================
-- 3. KNOWLEDGE BASE & HYBRID RAG (Created before Onboarding Tasks for FK)
-- ============================================================================

CREATE TABLE documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    collection text NOT NULL,
    team_id uuid REFERENCES teams(id) ON DELETE SET NULL,
    visibility text NOT NULL CHECK (visibility IN ('PUBLIC', 'VOLUNTEER_GLOBAL', 'TEAM_SCOPED', 'LEAD_ONLY', 'STAFF_ONLY')),
    title text NOT NULL,
    source_url text,
    current_version_id uuid,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_documents_acl ON documents (event_id, visibility, team_id);

CREATE TABLE document_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number int NOT NULL,
    content_markdown text NOT NULL,
    effective_from timestamptz NOT NULL DEFAULT NOW(),
    effective_until timestamptz,
    published_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (document_id, version_number)
);

ALTER TABLE documents
    ADD CONSTRAINT fk_documents_current_version
    FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

CREATE TABLE document_chunks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    chunk_index int NOT NULL,
    section_heading text,
    content text NOT NULL,
    content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    embedding vector(1536) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (document_version_id, chunk_index)
);
CREATE INDEX idx_document_chunks_tsv ON document_chunks USING GIN (content_tsv);
CREATE INDEX idx_document_chunks_hnsw ON document_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- ============================================================================
-- 4. VOLUNTEER LIFECYCLE, ONBOARDING & TRAINING
-- ============================================================================

CREATE TABLE volunteer_applications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    preferred_team_ids uuid[] NOT NULL DEFAULT '{}',
    preferred_roles text[] NOT NULL DEFAULT '{}',
    skills text[] NOT NULL DEFAULT '{}',
    experience_summary text,
    availability_notes text,
    emergency_contact_name text,
    emergency_contact_phone text,
    status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'WAITLISTED', 'REJECTED', 'ONBOARDED')),
    assigned_team_id uuid REFERENCES teams(id),
    reviewed_by uuid REFERENCES users(id),
    submitted_at timestamptz,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, user_id)
);
CREATE INDEX idx_volunteer_applications_status ON volunteer_applications (event_id, status);

CREATE TABLE volunteer_application_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id uuid NOT NULL REFERENCES volunteer_applications(id) ON DELETE CASCADE,
    from_status text,
    to_status text NOT NULL,
    actor_user_id uuid NOT NULL REFERENCES users(id),
    reason text,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_volunteer_app_history_app ON volunteer_application_history (application_id, created_at);

CREATE TABLE volunteer_profiles (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    badge_code text NOT NULL,
    onboarding_completed_at timestamptz,
    tshirt_size text,
    notes text,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, badge_code)
);

CREATE TABLE onboarding_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    name text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_onboarding_templates_scope ON onboarding_templates (event_id, team_id);

CREATE TABLE onboarding_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id uuid NOT NULL REFERENCES onboarding_templates(id) ON DELETE CASCADE,
    code text NOT NULL,
    title text NOT NULL,
    description text,
    task_type text NOT NULL CHECK (task_type IN ('PROFILE_CONFIRM', 'DOCUMENT_ACK', 'AVAILABILITY_CONFIRM', 'ORIENTATION', 'SAFETY_ACK')),
    document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
    is_required boolean NOT NULL DEFAULT true,
    blocks_shift_booking boolean NOT NULL DEFAULT true,
    sort_order int NOT NULL DEFAULT 0,
    UNIQUE (template_id, code)
);

CREATE TABLE onboarding_completions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id uuid NOT NULL REFERENCES onboarding_tasks(id) ON DELETE CASCADE,
    acknowledged_document_version_id uuid REFERENCES document_versions(id),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED')),
    completed_at timestamptz,
    UNIQUE (user_id, task_id)
);

CREATE TABLE training_modules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    title text NOT NULL,
    content_url text,
    is_mandatory boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_training_modules_scope ON training_modules (event_id, team_id);

CREATE TABLE training_completions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    module_id uuid NOT NULL REFERENCES training_modules(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    score int,
    completed_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (module_id, user_id)
);

-- ============================================================================
-- 5. SHIFT MANAGEMENT & QR ATTENDANCE
-- ============================================================================

CREATE TABLE shift_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operational_area_id uuid NOT NULL REFERENCES operational_areas(id) ON DELETE CASCADE,
    title text NOT NULL,
    default_capacity int NOT NULL CHECK (default_capacity > 0),
    requires_onboarding boolean NOT NULL DEFAULT true,
    description text
);

CREATE TABLE shifts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    operational_area_id uuid NOT NULL REFERENCES operational_areas(id) ON DELETE CASCADE,
    template_id uuid REFERENCES shift_templates(id) ON DELETE SET NULL,
    lead_user_id uuid REFERENCES users(id),
    title text NOT NULL,
    location_detail text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    capacity int NOT NULL CHECK (capacity > 0),
    booked_count int NOT NULL DEFAULT 0 CHECK (booked_count >= 0 AND booked_count <= capacity),
    min_coverage_override int,
    requires_onboarding boolean NOT NULL DEFAULT true,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('DRAFT', 'PUBLISHED', 'OPEN', 'FULL', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);
CREATE INDEX idx_shifts_event_team_time ON shifts (event_id, team_id, starts_at);
CREATE INDEX idx_shifts_area_time ON shifts (operational_area_id, starts_at, ends_at);

CREATE TABLE shift_requirements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    required_training_module_id uuid REFERENCES training_modules(id) ON DELETE CASCADE,
    required_skill text,
    min_experience_level text
);
CREATE INDEX idx_shift_requirements_shift ON shift_requirements (shift_id);

CREATE TABLE shift_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'BOOKED' CHECK (status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'EXCUSED_ABSENCE', 'REASSIGNED')),
    assigned_by uuid REFERENCES users(id),
    is_override boolean NOT NULL DEFAULT false,
    override_reason text,
    booked_at timestamptz NOT NULL DEFAULT NOW(),
    confirmed_at timestamptz,
    cancelled_at timestamptz,
    cancellation_reason text
);
CREATE UNIQUE INDEX uq_shift_assignments_active
    ON shift_assignments (shift_id, user_id)
    WHERE status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED');
CREATE INDEX idx_shift_assignments_user_status ON shift_assignments (user_id, status);

CREATE TABLE shift_swap_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    assignment_id uuid NOT NULL REFERENCES shift_assignments(id) ON DELETE CASCADE,
    requester_user_id uuid NOT NULL REFERENCES users(id),
    target_user_id uuid REFERENCES users(id),
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
    reviewed_by uuid REFERENCES users(id),
    reviewed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_shift_swaps_status ON shift_swap_requests (status, created_at);

CREATE TABLE shift_attendance (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    assignment_id uuid NOT NULL UNIQUE REFERENCES shift_assignments(id) ON DELETE CASCADE,
    shift_id uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    checked_in_at timestamptz,
    checked_in_by uuid REFERENCES users(id),
    method text NOT NULL CHECK (method IN ('QR', 'MANUAL_LIST')),
    checked_out_at timestamptz,
    notes text
);
CREATE INDEX idx_shift_attendance_shift_user ON shift_attendance (shift_id, user_id);

CREATE TABLE checkin_tokens (
    jti uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_checkin_tokens_user_exp ON checkin_tokens (user_id, expires_at);

-- ============================================================================
-- 6. MEAL MANAGEMENT & DIETARY PRIVACY
-- ============================================================================

CREATE TABLE meal_entitlements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    role_code text NOT NULL,
    service_date date NOT NULL,
    max_lunch_per_day int NOT NULL DEFAULT 1,
    max_dinner_per_day int NOT NULL DEFAULT 1,
    is_active boolean NOT NULL DEFAULT true,
    UNIQUE (event_id, role_code, service_date)
);

CREATE TABLE meal_locations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    name text NOT NULL,
    venue_zone text NOT NULL,
    description text,
    UNIQUE (event_id, name)
);

CREATE TABLE meal_periods (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    location_id uuid NOT NULL REFERENCES meal_locations(id) ON DELETE CASCADE,
    meal_type text NOT NULL CHECK (meal_type IN ('LUNCH', 'DINNER')),
    service_date date NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    capacity int NOT NULL CHECK (capacity > 0),
    booked_count int NOT NULL DEFAULT 0 CHECK (booked_count >= 0 AND booked_count <= capacity),
    booking_deadline timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'CANCELLED')),
    CHECK (ends_at > starts_at)
);
CREATE INDEX idx_meal_periods_lookup ON meal_periods (event_id, service_date, meal_type, starts_at);

CREATE TABLE meal_options (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    meal_period_id uuid NOT NULL REFERENCES meal_periods(id) ON DELETE CASCADE,
    label text NOT NULL,
    dietary_tags text[] NOT NULL DEFAULT '{}',
    estimated_portions int
);
CREATE INDEX idx_meal_options_period ON meal_options (meal_period_id);

CREATE TABLE meal_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    meal_period_id uuid NOT NULL REFERENCES meal_periods(id) ON DELETE CASCADE,
    meal_option_id uuid REFERENCES meal_options(id) ON DELETE SET NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'CANCELLED', 'NO_SHOW')),
    is_coverage_override boolean NOT NULL DEFAULT false,
    override_by uuid REFERENCES users(id),
    override_reason text,
    reserved_at timestamptz NOT NULL DEFAULT NOW(),
    cancelled_at timestamptz
);
CREATE UNIQUE INDEX uq_meal_reservations_active
    ON meal_reservations (meal_period_id, user_id)
    WHERE status IN ('CONFIRMED', 'CHECKED_IN');
CREATE INDEX idx_meal_reservations_user_status ON meal_reservations (user_id, status);

CREATE TABLE meal_attendance (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id uuid NOT NULL UNIQUE REFERENCES meal_reservations(id) ON DELETE CASCADE,
    checked_in_at timestamptz NOT NULL DEFAULT NOW(),
    checked_in_by uuid REFERENCES users(id)
);

CREATE TABLE dietary_preferences (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    diet_category text NOT NULL DEFAULT 'STANDARD',
    allergies text[] NOT NULL DEFAULT '{}',
    notes text,
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 7. VOLUNTEER EVENTS & COMMUNITY ACTIVITIES
-- ============================================================================

CREATE TABLE volunteer_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    title text NOT NULL,
    category text NOT NULL,
    description text,
    location text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    capacity int NOT NULL CHECK (capacity > 0),
    registered_count int NOT NULL DEFAULT 0 CHECK (registered_count >= 0 AND registered_count <= capacity),
    registration_deadline timestamptz NOT NULL,
    waitlist_enabled boolean NOT NULL DEFAULT true,
    qr_checkin_enabled boolean NOT NULL DEFAULT true,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('DRAFT', 'OPEN', 'FULL', 'COMPLETED', 'CANCELLED')),
    created_by uuid REFERENCES users(id),
    CHECK (ends_at > starts_at)
);
CREATE INDEX idx_volunteer_events_event_time ON volunteer_events (event_id, starts_at);

CREATE TABLE event_eligibility (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    volunteer_event_id uuid NOT NULL REFERENCES volunteer_events(id) ON DELETE CASCADE,
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    role_code text,
    min_application_status text NOT NULL DEFAULT 'ACCEPTED'
);
CREATE INDEX idx_event_eligibility_event ON event_eligibility (volunteer_event_id);

CREATE TABLE event_registrations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    volunteer_event_id uuid NOT NULL REFERENCES volunteer_events(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'REGISTERED' CHECK (status IN ('REGISTERED', 'CHECKED_IN', 'CANCELLED', 'NO_SHOW')),
    registered_at timestamptz NOT NULL DEFAULT NOW(),
    cancelled_at timestamptz
);
CREATE UNIQUE INDEX uq_event_registrations_active
    ON event_registrations (volunteer_event_id, user_id)
    WHERE status IN ('REGISTERED', 'CHECKED_IN');

CREATE TABLE event_waitlists (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    volunteer_event_id uuid NOT NULL REFERENCES volunteer_events(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position_seq bigserial,
    status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'PROMOTED', 'CANCELLED')),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (volunteer_event_id, user_id)
);

CREATE TABLE event_attendance (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    registration_id uuid NOT NULL UNIQUE REFERENCES event_registrations(id) ON DELETE CASCADE,
    checked_in_at timestamptz NOT NULL DEFAULT NOW(),
    checked_in_by uuid REFERENCES users(id)
);

-- ============================================================================
-- 8. COMMUNICATIONS, ISSUES & AI TRACEABILITY
-- ============================================================================

CREATE TABLE announcements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    channel_type text NOT NULL CHECK (channel_type IN ('GLOBAL', 'TEAM', 'LEAD', 'SHIFT', 'EVENT', 'EMERGENCY')),
    target_team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    target_shift_id uuid REFERENCES shifts(id) ON DELETE CASCADE,
    target_event_id uuid REFERENCES volunteer_events(id) ON DELETE CASCADE,
    priority text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL', 'HIGH', 'URGENT')),
    requires_acknowledgement boolean NOT NULL DEFAULT false,
    title text NOT NULL,
    body text NOT NULL,
    published_by uuid NOT NULL REFERENCES users(id),
    scheduled_for timestamptz,
    published_at timestamptz,
    expires_at timestamptz
);
CREATE INDEX idx_announcements_scope ON announcements (event_id, channel_type, published_at);

CREATE TABLE announcement_recipients (
    announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at timestamptz,
    read_at timestamptz,
    acknowledged_at timestamptz,
    PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX idx_announcement_recipients_user ON announcement_recipients (user_id, acknowledged_at);

CREATE TABLE notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel text NOT NULL CHECK (channel IN ('IN_APP', 'EMAIL', 'WEB_PUSH')),
    category text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    reference_type text,
    reference_id uuid,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
    read_at timestamptz,
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_notifications_user_unread ON notifications (user_id, read_at, created_at);

CREATE TABLE operational_issues (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    operational_area_id uuid REFERENCES operational_areas(id) ON DELETE SET NULL,
    shift_id uuid REFERENCES shifts(id) ON DELETE SET NULL,
    reported_by uuid NOT NULL REFERENCES users(id),
    assigned_to uuid REFERENCES users(id),
    severity text NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    title text NOT NULL,
    description text NOT NULL,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'ESCALATED', 'RESOLVED')),
    escalated_at timestamptz,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_operational_issues_status ON operational_issues (event_id, status, severity);

CREATE TABLE ai_conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    profile_type text NOT NULL,
    title text,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ai_conversations_user ON ai_conversations (user_id, created_at);

CREATE TABLE ai_tool_executions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid REFERENCES ai_conversations(id) ON DELETE SET NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel text NOT NULL CHECK (channel IN ('WEB_AI', 'MCP')),
    tool_name text NOT NULL,
    correlation_id uuid NOT NULL,
    duration_ms int NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('SUCCESS', 'DENIED', 'CONFLICT', 'ERROR')),
    error_code text,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ai_tool_executions_user ON ai_tool_executions (user_id, created_at);

-- ============================================================================
-- 9. PUBLIC CATALOG & ATTENDEE SANDBOX
-- ============================================================================

CREATE TABLE public_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    title text NOT NULL,
    stage_name text NOT NULL,
    track text NOT NULL,
    description text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    search_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || track || ' ' || description)) STORED
);
CREATE INDEX idx_public_sessions_tsv ON public_sessions USING GIN (search_tsv);
CREATE INDEX idx_public_sessions_time ON public_sessions (event_id, starts_at);

CREATE TABLE speakers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    full_name text NOT NULL,
    role_title text NOT NULL,
    company_name text NOT NULL,
    bio text,
    topics text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_speakers_event_name ON speakers (event_id, full_name);

CREATE TABLE companies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    name text NOT NULL,
    category text NOT NULL,
    stage text,
    country text,
    booth_location text,
    description text
);
CREATE INDEX idx_companies_event_cat ON companies (event_id, category, name);

CREATE TABLE attendee_agenda_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES public_sessions(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, session_id)
);

CREATE TABLE meeting_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    requester_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
    target_label text NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    location text,
    status text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'CONFIRMED', 'DECLINED', 'CANCELLED')),
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_meeting_requests_user ON meeting_requests (requester_user_id, starts_at);

-- ============================================================================
-- 10. RELIABILITY, AUDIT, GOVERNANCE & ANALYTICS
-- ============================================================================

CREATE TABLE audit_logs (
    id bigserial PRIMARY KEY,
    correlation_id uuid NOT NULL,
    actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    channel text NOT NULL CHECK (channel IN ('WEB', 'MCP', 'AI', 'WORKER', 'SYSTEM')),
    action text NOT NULL,
    resource_type text NOT NULL,
    resource_id text NOT NULL,
    before_state jsonb,
    after_state jsonb,
    reason text,
    ip_hash text,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_logs_resource ON audit_logs (resource_type, resource_id, created_at);
CREATE INDEX idx_audit_logs_actor ON audit_logs (actor_user_id, created_at);

CREATE TABLE idempotency_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    status text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
    response_status int,
    response_body jsonb,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (actor_user_id, endpoint, idempotency_key)
);

CREATE TABLE outbox_events (
    id bigserial PRIMARY KEY,
    event_type text NOT NULL,
    aggregate_type text NOT NULL,
    aggregate_id uuid NOT NULL,
    correlation_id uuid NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'DELIVERED', 'DEAD_LETTER')),
    attempts int NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
    last_error text,
    processed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_outbox_pending ON outbox_events (status, next_attempt_at) WHERE status IN ('PENDING', 'PROCESSING');

CREATE TABLE integration_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    direction text NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
    integration_name text NOT NULL,
    correlation_id uuid NOT NULL,
    status_code int,
    duration_ms int NOT NULL,
    error_summary text,
    created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_integration_logs_name ON integration_logs (integration_name, created_at);

CREATE TABLE consent_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose text NOT NULL,
    policy_version text NOT NULL,
    granted boolean NOT NULL,
    granted_at timestamptz NOT NULL DEFAULT NOW(),
    withdrawn_at timestamptz
);
CREATE INDEX idx_consent_records_user ON consent_records (user_id, purpose);

CREATE TABLE data_retention_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    retention_until timestamptz NOT NULL,
    action text NOT NULL CHECK (action IN ('ANONYMIZE', 'DELETE')),
    executed_at timestamptz
);
CREATE INDEX idx_data_retention_due ON data_retention_records (retention_until) WHERE executed_at IS NULL;

CREATE TABLE analytics_daily_snapshots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    snapshot_date date NOT NULL,
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    metrics jsonb NOT NULL,
    computed_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_analytics_daily_snapshot
    ON analytics_daily_snapshots (event_id, snapshot_date, COALESCE(team_id, '00000000-0000-0000-0000-000000000000'::uuid));
