-- Changing any password signs everyone out for good. The generation only moves
-- forward, so restoring an earlier password cannot revive earlier sessions.
-- Existing sessions have no generation: everyone signs in once after this release.
CREATE TABLE auth_credential_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
 generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
 changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION advance_credential_generation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.fingerprint IS DISTINCT FROM OLD.fingerprint THEN
  NEW.generation := OLD.generation + 1; NEW.changed_at := now();
 ELSE
  NEW.generation := OLD.generation; NEW.changed_at := OLD.changed_at;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER credential_generation BEFORE UPDATE ON auth_credential_state
 FOR EACH ROW EXECUTE FUNCTION advance_credential_generation();
ALTER TABLE auth_sessions ADD COLUMN credential_generation bigint;
REVOKE ALL ON auth_credential_state FROM PUBLIC;
GRANT SELECT,INSERT ON auth_credential_state TO satima_app;
GRANT UPDATE (fingerprint) ON auth_credential_state TO satima_app;
