-- Sessions belong to the set of passwords in force when they were issued. Changing
-- any password signs everyone out. Existing sessions have no version, so everyone
-- signs in once more after this release.
ALTER TABLE auth_sessions ADD COLUMN credential_version text CHECK (credential_version ~ '^[a-f0-9]{64}$');
