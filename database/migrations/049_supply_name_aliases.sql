-- Spellings a person has confirmed belong to a farmer. Links created by earlier imports
-- are not evidence: they could rest on a shared phone alone. Owner-only; the
-- application role has no access.
CREATE TABLE farmer_supply_name_aliases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 farmer_id uuid NOT NULL REFERENCES farmers(id) ON DELETE RESTRICT,
 name_key text NOT NULL CHECK (name_key = lower(btrim(name_key)) AND name_key <> ''),
 source_name text NOT NULL,
 verified_by text NOT NULL CHECK (length(btrim(verified_by)) BETWEEN 2 AND 150),
 verified_at timestamptz NOT NULL DEFAULT now(),
 revoked_by text,
 revoked_at timestamptz,
 CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX farmer_supply_name_alias_active ON farmer_supply_name_aliases(farmer_id,name_key) WHERE revoked_at IS NULL;
REVOKE ALL ON farmer_supply_name_aliases FROM PUBLIC;
