-- Hookbox initial D1 schema

CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  response_status INTEGER NOT NULL DEFAULT 200,
  response_headers TEXT NOT NULL DEFAULT '{"content-type":"application/json"}',
  response_body TEXT NOT NULL DEFAULT '{"ok":true}',
  response_delay_ms INTEGER NOT NULL DEFAULT 0,
  tunnel_url TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL,
  body_base64 TEXT NOT NULL,
  body_text TEXT,
  body_size INTEGER NOT NULL,
  content_type TEXT,
  source_ip TEXT,
  received_at TEXT NOT NULL,
  FOREIGN KEY (endpoint_id) REFERENCES endpoints(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_events_endpoint_received
  ON events(endpoint_id, received_at DESC);

CREATE TABLE IF NOT EXISTS replays (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  target_url TEXT NOT NULL,
  via TEXT NOT NULL,
  status INTEGER,
  duration_ms INTEGER,
  response_headers TEXT,
  response_body TEXT,
  error TEXT,
  replayed_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_replays_event_replayed
  ON replays(event_id, replayed_at DESC);
