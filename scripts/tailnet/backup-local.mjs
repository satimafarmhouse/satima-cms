// Nightly encrypted backup of the Mac Mini (local database): the satima-tailnet PostgreSQL that the
// phone app edits. Edits there never reach Neon, so this is their only backup.
//
// - pg_dump runs inside the satima-tailnet-postgres-1 container and streams straight into
//   AES-256-GCM encryption: no plaintext dump ever touches disk.
// - Same archive format as the Neon backups (SATIMA01 header), so scripts/tailnet/restore-encrypted.mjs
//   restores it with the same key.
// - Every archive is authenticated through EOF and checked for the PGDMP header before its .sha256
//   sidecar is written. Verified archives older than 30 days are removed (the newest 7 are always kept).
// - Run by launchd as com.satima.tailnet.backup at 01:30 (scripts/tailnet/install-local-backup.sh).
//
// Env: BACKUP_KEY_FILE (32 random bytes, mode 600, outside every repo), BACKUP_DIR (default
// ~/SatimaBackups/preview, outside every git checkout), DOCKER.
// `--self-test` exercises encryption, verification and retention on synthetic data in a temp folder.
import {spawn} from 'node:child_process';
import {createCipheriv, createHash, randomBytes} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, open, readdir, rename, rm, stat, unlink, utimes, writeFile} from 'node:fs/promises';
import {tmpdir, homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {inspect} from '../../app/scripts/backup-hosted.mjs';

const MAGIC = Buffer.from('SATIMA01');
const CONTAINER = 'satima-tailnet-postgres-1';
const KEEP_DAYS = 30, KEEP_MIN = 7;
const NAME = /^satima-tailnet_\d{8}T\d{6}Z\.dump\.enc$/;
const stamp = () => new Date().toISOString();

async function loadKey() {
  const p = process.env.BACKUP_KEY_FILE; if (!p) throw new Error('BACKUP_KEY_FILE is required');
  const info = await stat(p); if (info.mode & 0o077) throw new Error('Backup key must be private (mode 0600)');
  const {readFile} = await import('node:fs/promises'); const k = await readFile(p);
  if (k.length !== 32) throw new Error('Backup key must contain 32 random bytes');
  return k;
}

// Write one encrypted archive from a plaintext stream, then authenticate it before keeping it.
async function writeArchive(dir, source, key, done = Promise.resolve()) {
  const t = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const file = join(dir, `satima-tailnet_${t}.dump.enc`), partial = file + '.partial';
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(MAGIC);
  try {
    await writeFile(partial, Buffer.concat([MAGIC, iv]), {flag: 'wx', mode: 0o600});
    await Promise.all([pipeline(source, cipher, createWriteStream(partial, {flags: 'a', mode: 0o600})), done]);
    const h = await open(partial, 'a'); try { await h.write(cipher.getAuthTag()); await h.sync(); } finally { await h.close(); }
    await rename(partial, file);
    await inspect(file); // decrypts through EOF (GCM tag) and checks the PGDMP header
    const hash = createHash('sha256'); for await (const b of createReadStream(file)) hash.update(b);
    await writeFile(file + '.sha256', hash.digest('hex') + '\n', {mode: 0o600, flag: 'wx'});
    return file;
  } catch (e) { await unlink(partial).catch(() => {}); throw e; }
}

// Remove verified archives (those with a .sha256) older than KEEP_DAYS, always keeping the newest KEEP_MIN.
async function prune(dir, now = Date.now()) {
  const files = (await readdir(dir)).filter(f => NAME.test(f)).sort().reverse();
  const removed = [];
  for (const [i, f] of files.entries()) {
    if (i < KEEP_MIN) continue;
    const p = join(dir, f), age = now - (await stat(p)).mtimeMs;
    if (age < KEEP_DAYS * 864e5) continue;
    try { await stat(p + '.sha256'); } catch { continue; } // never remove an unverified archive
    await unlink(p); await unlink(p + '.sha256').catch(() => {}); removed.push(f);
  }
  return removed;
}

function dump(docker) {
  const p = spawn(docker, ['exec', CONTAINER, 'sh', '-c', 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl'], {stdio: ['ignore', 'pipe', 'pipe']});
  let err = ''; p.stderr.on('data', b => { if (err.length < 4000) err += b; });
  const done = new Promise((ok, fail) => { p.once('error', fail); p.once('close', c => c === 0 ? ok() : fail(new Error(`pg_dump exited with code ${c}${err ? ': ' + err.trim().split('\n').slice(-3).join(' / ') : ''}`))); });
  return {stream: p.stdout, done};
}
function dockerUp(docker) { return new Promise(r => { const p = spawn(docker, ['inspect', '-f', '{{.State.Running}}', CONTAINER], {stdio: ['ignore', 'pipe', 'ignore']}); let o = ''; p.stdout.on('data', b => o += b); p.once('error', () => r(false)); p.once('close', c => r(c === 0 && o.trim() === 'true')); }); }

async function main() {
  const dir = resolve(process.env.BACKUP_DIR || join(homedir(), 'SatimaBackups/preview'));
  const docker = process.env.DOCKER || '/Applications/Docker.app/Contents/Resources/bin/docker';
  const key = await loadKey();
  await mkdir(dir, {recursive: true, mode: 0o700});
  if (!(await dockerUp(docker))) throw new Error(`Docker Desktop or the ${CONTAINER} container isn't running, so nothing was backed up`);
  const d = dump(docker);
  const file = await writeArchive(dir, d.stream, key, d.done);
  const removed = await prune(dir);
  console.log(`${stamp()} ✓ ${file} (${((await stat(file)).size / 1e6).toFixed(1)} MB, verified${removed.length ? `; removed ${removed.length} older than ${KEEP_DAYS} days` : ''})`);
}

async function selfTest() {
  const dir = await mkdtemp(join(tmpdir(), 'satima-backup-test-'));
  try {
    const keyFile = join(dir, 'k'); await writeFile(keyFile, randomBytes(32), {mode: 0o600}); process.env.BACKUP_KEY_FILE = keyFile;
    const key = await loadKey();
    const fake = () => Readable.from([Buffer.from('PGDMP'), randomBytes(200000)]);
    const f = await writeArchive(dir, fake(), key);
    console.log('archive written and verified:', NAME.test(f.split('/').pop()));
    // A tampered archive must fail authentication.
    const h = await open(f, 'r+'); await h.write(Buffer.from([0xff]), 0, 1, 40); await h.close();
    let rejected = false; try { await inspect(f); } catch { rejected = true; } console.log('tampered archive rejected:', rejected);
    // Retention: 10 old verified archives -> newest 7 kept; a fresh one and an unverified old one are kept.
    const old = Date.now() / 1000 - 40 * 86400;
    for (let i = 0; i < 10; i++) { const n = join(dir, `satima-tailnet_2026010${i}T000000Z.dump.enc`.replace('0010', '0110')); await writeFile(n, 'x'); await writeFile(n + '.sha256', 'x'); await utimes(n, old, old); }
    const unverified = join(dir, 'satima-tailnet_20250101T000000Z.dump.enc'); await writeFile(unverified, 'x'); await utimes(unverified, old, old);
    const removed = await prune(dir);
    const left = (await readdir(dir)).filter(x => NAME.test(x));
    console.log('retention removed', removed.length, '| kept', left.length, '| unverified kept:', left.includes('satima-tailnet_20250101T000000Z.dump.enc'));
  } finally { await rm(dir, {recursive: true, force: true}); }
}

try { await (process.argv.includes('--self-test') ? selfTest() : main()); }
catch (e) { console.error(`${stamp()} ✗ Mac Mini (local database) backup failed: ${e.message}`); process.exitCode = 1; }
