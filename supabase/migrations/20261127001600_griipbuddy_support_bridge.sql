CREATE TABLE meldiq.griipbuddy_support_cases (
  id text PRIMARY KEY NOT NULL,
  market_id text NOT NULL,
  linked_at bigint NOT NULL
);

CREATE TABLE meldiq.griipbuddy_support_receipts (
  case_id text NOT NULL REFERENCES meldiq.griipbuddy_support_cases(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  message_id text NOT NULL,
  received_at bigint NOT NULL,
  PRIMARY KEY (case_id, message_id)
);

CREATE TABLE meldiq.griipbuddy_support_actions (
  case_id text NOT NULL REFERENCES meldiq.griipbuddy_support_cases(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  event_id text NOT NULL,
  agent_id text NOT NULL,
  fingerprint text NOT NULL,
  payload text,
  accepted_at bigint NOT NULL,
  retry_at bigint NOT NULL,
  attempts bigint NOT NULL,
  bridged_at bigint,
  failure_status bigint,
  PRIMARY KEY (case_id, event_id)
);
CREATE INDEX griipbuddy_support_actions_retry ON meldiq.griipbuddy_support_actions(retry_at);

ALTER TABLE meldiq.griipbuddy_support_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_actions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON meldiq.griipbuddy_support_cases, meldiq.griipbuddy_support_receipts, meldiq.griipbuddy_support_actions
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON meldiq.griipbuddy_support_cases, meldiq.griipbuddy_support_receipts, meldiq.griipbuddy_support_actions
  TO meldiq_api;
CREATE POLICY trusted_backend ON meldiq.griipbuddy_support_cases FOR ALL TO meldiq_api USING (true) WITH CHECK (true);
CREATE POLICY trusted_backend ON meldiq.griipbuddy_support_receipts FOR ALL TO meldiq_api USING (true) WITH CHECK (true);
CREATE POLICY trusted_backend ON meldiq.griipbuddy_support_actions FOR ALL TO meldiq_api USING (true) WITH CHECK (true);
