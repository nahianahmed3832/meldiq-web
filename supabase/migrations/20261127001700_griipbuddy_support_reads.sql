ALTER TABLE meldiq.griipbuddy_support_receipts ADD COLUMN message_sequence bigint;

CREATE TABLE meldiq.griipbuddy_support_reads (
  case_id text NOT NULL REFERENCES meldiq.griipbuddy_support_cases(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  agent_id text NOT NULL,
  through_sequence bigint NOT NULL,
  PRIMARY KEY (case_id, agent_id)
);
ALTER TABLE meldiq.griipbuddy_support_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE meldiq.griipbuddy_support_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON meldiq.griipbuddy_support_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON meldiq.griipbuddy_support_reads TO meldiq_api;
CREATE POLICY trusted_backend ON meldiq.griipbuddy_support_reads FOR ALL TO meldiq_api USING (true) WITH CHECK (true);
