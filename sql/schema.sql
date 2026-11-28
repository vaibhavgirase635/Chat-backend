BEGIN;

CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS chats (
    id uuid PRIMARY KEY,
    member_a_id uuid NOT NULL REFERENCES users(id),
    member_b_id uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (member_a_id < member_b_id),
    UNIQUE (member_a_id, member_b_id)
);

CREATE INDEX IF NOT EXISTS chats_member_b_idx ON chats (member_b_id);

COMMIT;
