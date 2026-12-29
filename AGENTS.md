# Working on this repository

Shared rules for Codex, Claude Code and people.

- This repository is public. Never commit real names, phone numbers, IDs, business figures, source files or credentials. Tests use fictional data.
- Only the owner runs production migrations, imports, data changes and deployments. Changes to sign-in or permissions need the owner's approval first.
- One owner per task and one branch per task (`codex/...` or `claude/...`), in its own worktree. Check open branches before starting. The other agent reviews; nobody approves their own change.
- Avoid parallel edits to `app/server.mjs`, `app/public/app.js` and `app/public/style.css`.
- Never edit an applied migration. Reserve the next number across all open branches: 044 is used twice, 046 is customer editing, copied unchanged from `codex/customer-gender-admin-editing` because it was already on the live database (keep the two files identical), 047 is the supply-history identity and 048 is session generations, and 049 is approved supply names. Next free: 050.
- Owner decisions: changing any password signs everyone out; National IDs and KRA PINs are visible only to the Administrator account.
- A migration that grants privileges must also update `database/grants/satima_app.sql`.
- Importers need a test in `app/tests/owner-scripts.test.mjs`: first run, repeat run and a second period.
- Before handing over, run the unit tests with `TEST_OWNER_DATABASE_URL` set to a disposable server, and `node app/scripts/test-hosted.mjs`.
