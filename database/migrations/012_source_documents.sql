-- Store original registration forms in the protected database, rather than
-- relying on ignored local files or public web-server paths.
ALTER TABLE farmer_registration_sources
  ADD COLUMN IF NOT EXISTS document_filename text,
  ADD COLUMN IF NOT EXISTS document_content_type text NOT NULL DEFAULT 'application/pdf',
  ADD COLUMN IF NOT EXISTS document_bytes bytea,
  ADD COLUMN IF NOT EXISTS document_size_bytes integer,
  ADD COLUMN IF NOT EXISTS document_attached_at timestamptz;

ALTER TABLE farmer_registration_sources
  ADD CONSTRAINT farmer_registration_sources_content_type_check
  CHECK (document_content_type = 'application/pdf');

ALTER TABLE farmer_registration_sources
  ADD CONSTRAINT farmer_registration_sources_size_check
  CHECK (document_size_bytes IS NULL OR document_size_bytes > 0);

CREATE INDEX IF NOT EXISTS sources_document_ready
  ON farmer_registration_sources(farmer_id)
  WHERE document_bytes IS NOT NULL;
