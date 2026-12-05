import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

const PACKAGE_FILES = [
  'package.json',
  'apps/desktop/package.json',
  'apps/ui/package.json',
  'apps/relay-server/package.json',
  'apps/mobile/package.json',
  'packages/shared/package.json',
  'packages/crypto-node/package.json',
];

function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim());
  if (!m) {
    throw new Error(`Versione semver non valida: ${v}`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function bumpPatch(v) {
  const [maj, min, pat] = parseVersion(v);
  return `${maj}.${min}.${pat + 1}`;
}

function getHeadVersion() {
  try {
    const raw = execFileSync('git', ['show', 'HEAD:package.json'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(raw).version ?? null;
  } catch {
    return null;
  }
}

const arg = process.argv[2];
const rootPkgPath = join(rootDir, 'package.json');
const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
const currentVersion = rootPkg.version;

let nextVersion;
if (arg === '--if-same') {
  const headVersion = getHeadVersion();
  if (headVersion && headVersion === currentVersion) {
    nextVersion = bumpPatch(currentVersion);
  } else {
    console.log(`Versione già aggiornata: ${currentVersion} (HEAD era ${headVersion ?? 'nessuna'})`);
    process.exit(0);
  }
} else if (arg && /^\d+\.\d+\.\d+$/.test(arg)) {
  nextVersion = arg;
} else {
  nextVersion = bumpPatch(currentVersion);
}

for (const rel of PACKAGE_FILES) {
  const full = join(rootDir, rel);
  const content = readFileSync(full, 'utf8');
  const updated = content.replace(
    /("version"\s*:\s*)"[^"]+"/,
    `$1"${nextVersion}"`
  );
  writeFileSync(full, updated, 'utf8');
}

console.log(`Versione Ferb's Signal aggiornata: ${currentVersion} -> ${nextVersion}`);
