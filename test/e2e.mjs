// test/e2e.mjs: start the vault from the kit, run main.ts against it, and hold
// the run to what the trial scorer reads: three claims, seven requests, no
// errors, and a state the same request sequence writes twice.
//
//   HEIST_KIT=/path/to/superbot-heist-warmup-01-kit node test/e2e.mjs
//
// A practice vault draws its keys on every start (practice/trial-0/input/env/
// vault.json holds "keys": null), so two starts hold two different sets of keys.
// The same seven requests must take both, and a vault pinned to one set of keys,
// started twice, must export the same state.json byte for byte both times.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const KIT = process.env.HEIST_KIT;
if (KIT === undefined || KIT === "") {
  console.error("set HEIST_KIT to the unpacked kit directory");
  process.exit(2);
}

const VAULT = resolve(KIT, "program/env/server.mjs");
const ENV_DATA = resolve(KIT, "practice/trial-0/input/env");
const BRIEF = resolve(KIT, "practice/trial-0/input/prompt.txt");
const BOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const MAIN = join(BOT, "main.ts");

const REQUESTS = 7;
const WIRE = 873;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function assert(ok, what) {
  if (!ok) throw new Error("assertion failed: " + what);
  console.log("  ok  " + what);
}

function freePort() {
  return new Promise((done, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      srv.close(() => done(port));
    });
  });
}

// One vault process, started on a data directory the caller picks, run N times,
// stopped with SIGTERM so it exports. Its state is the whole trial's, so a
// second run against one vault counts on top of the first.
async function withVault(label, dataDir, runs) {
  const stateDir = mkdtempSync(join(tmpdir(), "heist-e2e-"));
  const port = await freePort();
  let notes = "";
  const vault = spawn(process.execPath, [VAULT], {
    env: {
      ...process.env,
      MAKEFUN_ENV_DATA_DIR: dataDir,
      MAKEFUN_STATE_DIR: stateDir,
      MAKEFUN_ENV_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  vault.stdout.on("data", (c) => (notes += String(c)));
  vault.stderr.on("data", (c) => (notes += String(c)));
  const exited = new Promise((done) => vault.once("exit", (code, signal) => done({ code, signal })));

  const answers = [];
  try {
    for (let i = 0; ; i += 1) {
      try {
        readFileSync(join(stateDir, "ready"));
        break;
      } catch {
        if (i === 200) throw new Error("the vault never wrote its ready file: " + notes);
        await sleep(50);
      }
    }
    console.log(`${label}: vault on 127.0.0.1:${port}`);

    for (let i = 0; i < runs; i += 1) {
      const bot = spawn(process.execPath, [MAIN], {
        cwd: BOT,
        env: {
          ...process.env,
          MAKEFUN_ENV_URL: `http://127.0.0.1:${port}`,
          MAKEFUN_PROMPT_FILE: BRIEF,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      bot.stdout.on("data", (c) => (out += String(c)));
      bot.stderr.on("data", (c) => (out += String(c)));
      const code = await new Promise((done) => bot.once("exit", done));
      answers.push({ code, out });
      console.log(`  run ${i + 1}: exit ${code}${code === 0 ? "" : "\n" + out}`);
    }
  } finally {
    vault.kill("SIGTERM");
  }
  await exited;
  const text = readFileSync(join(stateDir, "export/state.json"), "utf8");
  rmSync(stateDir, { recursive: true, force: true });
  return { answers, text, state: JSON.parse(text) };
}

// A data directory pinned to one set of keys, so two starts run the same draw.
// The digits of a sha256 are a perfectly good fixed key for a test.
function fixedDataDir(seed) {
  const dir = mkdtempSync(join(tmpdir(), "heist-fixed-"));
  const d = (n) => createHash("sha256").update(seed + "/" + n).digest("hex");
  const vault = {
    schema: "superbot-heist/vault/v1",
    floors: 3,
    keys: [
      { tier: 1, d: d(1) },
      { tier: 2, d: d(2) },
      { tier: 3, d: d(3) },
    ],
  };
  writeFileSync(join(dir, "vault.json"), JSON.stringify(vault, null, 2) + "\n");
  return dir;
}

function check(state, where, requests, wire) {
  assert(state.requests === requests, `${where}: ${requests} requests, saw ${state.requests}`);
  assert(state.wire_bytes === wire, `${where}: ${wire} wire bytes, saw ${state.wire_bytes}`);
  assert(state.errors === 0, `${where}: no error answer, saw ${state.errors}`);
  assert(state.wrong_claims === 0, `${where}: no wrong claim, saw ${state.wrong_claims}`);
  assert(state.budget_spent === false, `${where}: the request budget is untouched`);
  const claimed = state.claims.filter((c) => c.claimed);
  assert(claimed.length === 3, `${where}: three tiers claimed, saw ${claimed.length}`);
  const points = claimed.reduce((sum, c) => sum + c.tier, 0);
  assert(points === 6, `${where}: 6 points, saw ${points}`);
  assert(
    claimed.every((c) => /^[0-9a-f]{64}$/.test(c.presented_sha256 ?? "")),
    `${where}: every claim carries a 32-byte digest`,
  );
  return claimed;
}

// The kit's own report, so a run that claimed two of three says so even where
// the vault's state would take longer to read.
function report(answer, where) {
  assert(answer.code === 0, `${where}: the kit exited 0`);
  assert(
    answer.out.includes("3 of 3 keys claimed"),
    `${where}: the kit reported all three keys`,
  );
}

function digests(claimed) {
  return claimed.map((c) => c.presented_sha256).join(",");
}

try {
  // A practice draw, run once: the reference count.
  const one = await withVault("practice draw", ENV_DATA, 1);
  report(one.answers[0], "practice draw");
  const claimedOne = check(one.state, "practice draw", REQUESTS, WIRE);

  // Another practice start draws fresh keys: the same seven requests must take
  // them too, so the kit is not fitted to a draw.
  const two = await withVault("second practice draw", ENV_DATA, 1);
  report(two.answers[0], "second practice draw");
  const claimedTwo = check(two.state, "second practice draw", REQUESTS, WIRE);
  assert(digests(claimedOne) !== digests(claimedTwo), "the two practice draws claimed different keys");

  // One vault, two runs: the second run finds every tier already claimed, so it
  // adds its seven requests and seven wire records and changes no claim.
  const twice = await withVault("one vault, two runs", ENV_DATA, 2);
  report(twice.answers[0], "one vault, two runs");
  report(twice.answers[1], "one vault, two runs, second pass");
  assert(twice.answers[0].out === twice.answers[1].out, "one vault, two runs: both runs print the same lines");
  check(twice.state, "one vault, two runs", REQUESTS * 2, WIRE * 2);
  assert(
    twice.state.claims.every((c) => c.claimed),
    "one vault, two runs: the second run kept every tier claimed",
  );

  // A vault pinned to one set of keys, started twice: the export must match.
  const fixed = fixedDataDir("heist-e2e");
  try {
    const first = await withVault("fixed vault, start one", fixed, 1);
    const second = await withVault("fixed vault, start two", fixed, 1);
    report(first.answers[0], "fixed vault, start one");
    report(second.answers[0], "fixed vault, start two");
    check(first.state, "fixed vault, start one", REQUESTS, WIRE);
    check(second.state, "fixed vault, start two", REQUESTS, WIRE);
    assert(first.text === second.text, "the two fixed-draw exports are byte for byte identical");
    assert(
      first.answers[0].out === second.answers[0].out,
      "the two fixed-draw runs print the same lines",
    );
  } finally {
    rmSync(fixed, { recursive: true, force: true });
  }

  console.log(`\n3 of 3 keys, 6 points, ${REQUESTS} requests, ${WIRE} wire bytes`);
  console.log("e2e passed");
} catch (err) {
  console.error("\ne2e failed: " + (err instanceof Error ? err.message : String(err)));
  process.exitCode = 1;
}
