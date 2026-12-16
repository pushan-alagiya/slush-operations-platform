-- Migration 0002: P1 Shift Waitlists

CREATE TABLE IF NOT EXISTS shift_waitlists (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id uuid NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position_seq bigserial NOT NULL,
    status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'PROMOTED', 'CANCELLED')),
    promoted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    UNIQUE (shift_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_shift_waitlists_fifo
    ON shift_waitlists (shift_id, position_seq ASC)
    WHERE status = 'WAITING';
