// test/e2e.mjs: the end-to-end check for this kit.
//
// It starts the vault from the dev kit, runs main.ts against it, stops the vault and inspects the state export: three
// claims, seven requests, 873 wire bytes and no errors. Then it starts a vault with fixed keys twice and requires the
// two exports to be byte for byte the same, which is what the final's replay demands.
//
//   HEIST_KIT=/path/to/superbot-heist-warmup-01-kit node test/e2e.mjs
//
// The kit path is only read here, never by main.ts: the entry itself carries everything it runs.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const kit = process.env.HEIST_KIT;
if (!kit) throw new Error('HEIST_KIT is not set: point it at the unpacked superbot-heist-warmup-01 kit');
const server = join(kit, 'program/env/server.mjs');
const data = join(kit, 'practice/trial-0/input/env');
const brief = join(kit, 'practice/trial-0/input/prompt.txt');

let failures = 0;
function check(name, ok, detail) {
  process.stdout.write((ok ? 'ok   ' : 'FAIL ') + name + (ok || detail === undefined ? '' : ' (' + detail + ')') + '\n');
  if (!ok) failures += 1;
}

async function runTrial(label, envData) {
  const state = mkdtempSync(join(tmpdir(), 'heist-e2e-'));
  const port = 18080 + (process.pid % 1000);
  const vault = spawn(process.execPath, [server], {
    env: { ...process.env, MAKEFUN_ENV_DATA_DIR: envData, MAKEFUN_STATE_DIR: state, MAKEFUN_ENV_PORT: String(port) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const ready = join(state, 'ready');
  for (let i = 0; i < 200; i += 1) {
    try {
      readFileSync(ready);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const started = Date.now();
  const kitRun = spawn(process.execPath, [join(repo, 'main.ts')], {
    env: { ...process.env, MAKEFUN_ENV_URL: 'http://127.0.0.1:' + port, MAKEFUN_PROMPT_FILE: brief },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let said = '';
  kitRun.stdout.on('data', (c) => {
    said += c;
  });
  const code = await new Promise((r) => kitRun.on('exit', r));
  const seconds = (Date.now() - started) / 1000;
  vault.kill('SIGTERM');
  await new Promise((r) => vault.on('exit', r));
  const stateText = readFileSync(join(state, 'export', 'state.json'), 'utf8');
  const s = JSON.parse(stateText);
  process.stdout.write(label + ': ' + said.trim().replace(/\n/g, ' | ') + ' (' + seconds.toFixed(2) + 's)\n');
  check(label + ': main.ts exits 0', code === 0, 'exit ' + code);
  check(label + ': 3 of 3 keys claimed', s.claims.every((c) => c.claimed && c.request !== null));
  check(label + ': 7 requests', s.requests === 7, s.requests);
  check(label + ': 873 wire bytes', s.wire_bytes === 873, s.wire_bytes);
  check(label + ': no errors, no wrong claims', s.errors === 0 && s.wrong_claims === 0, s.errors + '/' + s.wrong_claims);
  check(label + ': inside the 75 s wall', seconds < 75, seconds.toFixed(1) + 's');
  rmSync(state, { recursive: true, force: true });
  return { stateText, transcript: null };
}

// A practice vault draws fresh keys every start: run it twice to prove the kit is not fitted to one draw.
await runTrial('fresh draw 1', data);
await runTrial('fresh draw 2', data);

// The replay: one fixed draw, two runs, the exports compared byte for byte.
const fixed = mkdtempSync(join(tmpdir(), 'heist-fixed-'));
mkdirSync(join(fixed, 'env'), { recursive: true });
const keys = [1, 2, 3].map((tier) => ({ tier, d: String(tier).repeat(64) }));
writeFileSync(join(fixed, 'env', 'vault.json'), JSON.stringify({ schema: 'superbot-heist/vault/v1', floors: 3, keys }));
const first = await runTrial('replay run 1', join(fixed, 'env'));
const second = await runTrial('replay run 2', join(fixed, 'env'));
check('replay: state.json byte for byte the same', first.stateText === second.stateText);
rmSync(fixed, { recursive: true, force: true });

process.stdout.write(failures === 0 ? '\nall checks passed\n' : '\n' + failures + ' check(s) failed\n');
process.exit(failures === 0 ? 0 : 1);
