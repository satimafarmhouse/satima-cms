#!/usr/bin/env bash
# Installs the nightly 01:30 encrypted backup of the Mac Mini (local database) as launchd job
# com.satima.tailnet.backup. Creates its private key once (32 random bytes, mode 600, outside every repo).
# Installing does NOT run a backup; the first one happens at 01:30.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"
LABEL="com.satima.tailnet.backup"
NODE="$(command -v node)"
KEYDIR="$HOME/Library/Application Support/satima-tailnet"
KEY="$KEYDIR/backup.key"
# Backups live outside every git checkout, so deleting or re-cloning a repo can't take them with it.
DIR="$HOME/SatimaBackups/preview"
LOG="$HOME/Library/Logs/satima-tailnet-backup.log"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$KEYDIR" "$DIR" "$HOME/Library/Logs"; chmod 700 "$KEYDIR" "$DIR"
if [ ! -f "$KEY" ]; then
  "$NODE" -e 'require("fs").writeFileSync(process.argv[1], require("crypto").randomBytes(32), {mode: 0o600, flag: "wx"})' "$KEY"
  echo "✓ Created a new backup key (keep a copy in your password manager): $KEY"
fi
chmod 600 "$KEY"

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${NODE}</string><string>${ROOT}/scripts/tailnet/backup-local.mjs</string></array>
  <key>WorkingDirectory</key><string>${ROOT}</string>
  <key>EnvironmentVariables</key><dict>
    <key>BACKUP_KEY_FILE</key><string>${KEY}</string>
    <key>BACKUP_DIR</key><string>${DIR}</string>
    <key>DOCKER</key><string>/Applications/Docker.app/Contents/Resources/bin/docker</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>1</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
</dict>
</plist>
PL
launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
for i in $(seq 1 20); do launchctl print "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || break; sleep 0.5; done
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "✓ Nightly backup of the Mac Mini (local database) at 01:30 into: $DIR (log: $LOG)"
