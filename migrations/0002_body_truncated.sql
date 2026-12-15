-- Flag events whose body exceeded MAX_BODY_BYTES and was stored truncated.
ALTER TABLE events ADD COLUMN body_truncated INTEGER NOT NULL DEFAULT 0;
