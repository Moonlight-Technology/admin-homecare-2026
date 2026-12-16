import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const env = { ...process.env };
for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^"|"$/g, ''); }
for (const key of ['DATABASE_URL', 'DIRECT_DATABASE_URL']) if (env[key] && !env[key].includes('connect_timeout')) env[key] += `${env[key].includes('?') ? '&' : '?'}connect_timeout=40&pool_timeout=90`;
const r = spawnSync(process.execPath, ['test/smoke/practitioner-documents.mjs'], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const redact = (t) => t.replace(/(postgres(ql)?:\/\/)\S+/g, '$1<redacted>');
process.stdout.write(redact(r.stdout ?? '')); process.stderr.write(redact(r.stderr ?? '')); process.exit(r.status ?? 1);
