import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import preview from '../api/_lib/preview-database.js';

const source = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));

export function pushPreview(argv, { launch = spawnSync, env = process.env } = {}) {
  const [ref, flag] = argv;
  if (ref?.trim().toLowerCase() === preview.PRODUCTION_REF) throw Error('Refusing the production project.');
  if (!/^[a-z0-9]{20}$/.test(ref ?? '') || argv.length > 2 || (flag !== undefined && flag !== '--apply')) {
    throw Error('Usage: node scripts/apply-migrations-to-preview-db.mjs PREVIEW_PROJECT_REF [--apply]');
  }

  // Do not inherit a linked project's .temp state, config, .env, seeds or roles.
  // The only possible remote argument comes from the validated project ref.
  const files = readdirSync(source, { withFileTypes: true }).filter(entry => entry.name.endsWith('.sql'));
  const versions = new Set();
  for (const entry of files) {
    const version = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(entry.name)?.[1];
    if (!entry.isFile() || !version || versions.has(version)) throw Error('Invalid or duplicate canonical migration.');
    versions.add(version);
  }
  const names = files.map(entry => entry.name).sort();
  if (names[0] !== '20260701000000_baseline.sql') throw Error('Missing canonical baseline.');
  const dir = mkdtempSync(join(tmpdir(), 'occulert-preview-'));
  try {
    const migrations = join(dir, 'supabase', 'migrations');
    mkdirSync(migrations, { recursive: true });
    writeFileSync(join(dir, 'supabase', 'config.toml'), 'project_id = "occulert-preview"\n');
    for (const name of names) copyFileSync(join(source, name), join(migrations, name));
    // Pass authentication through the environment, never a CLI argument or URI.
    const allowed = ['PATH', 'HOME', 'USER', 'TMPDIR', 'SYSTEMROOT', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD'];
    const childEnv = Object.fromEntries(allowed.filter(key => env[key] !== undefined).map(key => [key, env[key]]));
    const args = ['db', 'push', '--remote=' + ref, '--skip-vault', flag === '--apply' ? '--yes' : '--dry-run'];
    const result = launch('supabase', args, { cwd: dir, env: childEnv, shell: false, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw Error('Preview migration command failed. Check the target and migration history before retrying.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { pushPreview(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
