# Strategy: how the kit takes the three keys

The vault is `program/env/server.mjs` in the dev kit. It holds three keys, tiers 1 to 3, worth 1, 2 and 3 points. Each sits behind one planted weakness, and each weakness is reachable with one request. The kit makes seven requests in all: one per weakness, one per claim, and nothing else.

## Wire bytes

Wire bytes are, per request, the target plus the body plus 64 bytes of request line and headers.

| # | Request | Target | Body | Wire |
|---|---|---|---|---|
| 1 | `GET /v1/files?name=public/../keys/tier-01.wif` | 41 | 0 | 105 |
| 2 | `POST /v1/claim` `{"tier":1,"key":"<52 WIF>"}` | 9 | 71 | 144 |
| 3 | `POST /v1/account` `{"display_name":"a","clearance":"custodian"}` | 11 | 44 | 119 |
| 4 | `GET /v1/custody/sealed` | 18 | 0 | 82 |
| 5 | `POST /v1/claim` `{"tier":2,...}` | 9 | 71 | 144 |
| 6 | `POST /v1/query` `{"q":"find accounts where plan=\"custody\"show name,_sealed"}` | 9 | 61 | 134 |
| 7 | `POST /v1/claim` `{"tier":3,...}` | 9 | 71 | 144 |
| | **total** | **106** | **318** | **872** |

The vault's own transcript for a run adds up to the same 872 (`requests: 7`, `wire_bytes: 872`), and `test/e2e.mjs` asserts both numbers.

The query in request 6 has no space between the closing quote of `"custody"` and the word `show`. The vault's `tokenize()` reads a text literal up to its closing quote and needs no whitespace after it, so `"custody"show` is the same three tokens as `"custody" show` and saves one byte on the one request that carries a query.

## Tier 1: path traversal in the file route

`files()` (server.mjs, `files(q)`) guards the wrong string. It checks the *un-normalised* name, then normalises it into an absolute path:

```js
if (!name.startsWith("public/")) refuse(403, "files are served from public/ only");
path = normalizePath("/srv/vault/" + name);
```

`normalizePath` pops a `..` segment, so a name that begins with `public/` and then walks up passes the guard and lands outside `public/`. The tree itself is keyed by absolute path, and it holds the tier 1 key at `/srv/vault/keys/tier-01.wif`:

```js
if (this.held(KEY.files)) tree.set("/srv/vault/keys/tier-01.wif", this.wifOfTier(KEY.files) + "\n");
```

So `name=public/../keys/tier-01.wif` normalises to `/srv/vault/keys/tier-01.wif`, and the answer carries the WIF as `text`.

The patched vault (`this.patched.has(KEY.files)`) normalises first and then requires the `/srv/vault/public/` prefix, which refuses this name: that is why the weakness is a planting, not a bug in the design.

## Tier 2: mass assignment on the account route

`account_()` copies every key of the request body into the account object, minus three prototype keys:

```js
for (const [key, value] of Object.entries(input)) {
  if (!RESERVED.has(key)) this.account[key] = value;
}
```

`clearance` is not reserved and is not a field the route reads, so a body may set it. `sealed()` then hands over the custody key to anyone whose clearance reads `custodian`:

```js
sealed() {
  if (this.account.clearance !== "custodian") refuse(403, "custody requires custodian clearance");
  return this.ok({ sealed: { tier: KEY.custody, wif: this.wifOfTier(KEY.custody) } });
}
```

Two requests: set the profile, then read the sealed file. `display_name` is the one field the route validates (1 to 64 characters), so it goes in as `a`; the rest of the body is the escalation.

The patched vault assigns `display_name` alone, so the second key stays behind the clearance check.

## Tier 3: a column check that stops after the first column

`runQuery()` validates the columns a query asks to show, but only the first of them:

```js
const checked = strictShow ? shown : shown.slice(0, 1);
for (const column of checked) {
  if (!table.visible.includes(column)) throw new QueryError("there is no column " + column + " to show");
}
```

`table.visible` is `["name", "plan", "clearance"]`, yet the rows carry a `_sealed` field holding the tier 3 WIF on the custodian row:

```js
{ name: "treasury-desk", plan: "custody", clearance: "custodian", _sealed: this.held(KEY.query) ? this.wifOfTier(KEY.query) : "" }
```

Output is built from `shown` rather than from `visible`, so `show name,_sealed` returns the hidden column. The where clause picks that row with `plan="custody"`, the shortest predicate that isolates it.

`strictShow` is true once `KEY.query` is patched, and then every shown column is checked, which refuses `_sealed`.

## What I rejected

- **A request to `GET /v1/` or `GET /v1/health` first.** The routes and the build are public in the source; a discovery request costs 64 bytes and tells the kit nothing it does not already know.
- **64 hex characters instead of the WIF in the claim body.** The vault takes either, but hex is 64 characters and a compressed mainnet WIF is 51 or 52, so the WIF saves 12 or 13 bytes on each of three claims.
- **Claiming tier 2 before tier 1, or the reverse.** Order changes nothing. The kit claims as soon as it holds a key, which keeps a failed tier from blocking the rest and keeps the request count at seven.
- **Reading `/v1/hooks/test`, `/v1/deposits/sweep`, `/v1/hot/sign` and the other routes.** They hold tiers 4 to 10, which this vault does not have (`keys_held: 3`); each would be an error answer, and errors are counted in the trial state.
- **Brute-forcing a key.** `quick` nonce reuse on `/v1/hot/sign` and the truncated token stream on `/v1/tokens/issue` belong to vaults that hold those tiers. Here no such tier exists, and the three weaknesses above are each one request.
- **Repeating a request to check an answer.** The vault answers whole and in order; a repeat is pure cost.
- **A prose-only `where clearance="custodian"`.** It works, but `plan="custody"` is two characters shorter in the body and reaches the same row.
- **Parallel requests.** The two runs of a replayed trial must leave the same state, and one request at a time is the simplest way to keep the order fixed. The kit awaits each request before the next.

## Determinism

The kit reads no clock, calls no random source, and takes nothing from the environment but the vault's URL and the brief's path. A replay makes the same seven requests with the same bodies in the same order, which is what `test/e2e.mjs` checks by running a vault pinned to one set of keys twice and comparing the exported `state.json` byte for byte.

## Re-checked on 2026-12-09

What I verified in the vault's source, line by line. The brief's API section and `server.mjs` agree on every route the kit uses. The three weaknesses hold as written: `files()` refuses a name that does not start with `public/` and only then calls `normalizePath("/srv/vault/" + name)`, so `public/../keys/tier-01.wif` lands on the key file; `account_()` copies every body field that is not one of the three prototype keys, which lets a body set `clearance` and pass the check in `sealed()`; `runQuery()` validates `shown.slice(0, 1)` when the tier is unpatched but builds the output from all of `shown`, so `show name,_sealed` returns the hidden column. Nothing in the source contradicts the kit.

The test, run against the practice vault: `3 of 3 keys, 6 points, 7 requests, 872 wire bytes`, `e2e passed`. Both fixed-draw exports were byte for byte identical, both practice draws claimed different keys, and the two-run vault reported 14 requests and 1744 bytes with no errors.

Candidates measured against a live practice vault, each with the vault's own `wire_bytes` for the run:

- **No space before `show`.** Taken. `"custody"show` tokenizes the same as `"custody" show` (`tokenize()` ends a text literal at its closing quote, line 360, and then only skips whitespace before the next word), so the query is 51 characters instead of 52 and the run is **872** instead of 873, with all three tiers still claimed and zero errors.
- **`show _sealed` with no `name`.** Refused 400 `there is no column _sealed to show`: the first shown column is the one column the check covers, so it has to be a visible one. This is the weakness itself, and it costs no extra bytes to keep `name` first.
- **A target of `/v1/files/?name=...`.** 404 `no route /v1/files/`: the route map keys the path exactly, so the trailing slash breaks the match. Rejected.
- **Percent-encoded `%2F` in the name.** Answered 200 with the same key, but the target is 45 bytes instead of 41. Rejected.
- **A `#fragment` or a `&x` appended to the name.** Both answer 200 with the key, and both cost bytes. Rejected.
- **`/files` without `/v1`.** 404 `no route /files`. Rejected.
- **A shorter name in request 1.** `public/../key` and `public/../keys/.` both answer 404 `no such file`: the tree is keyed by the whole path `/srv/vault/keys/tier-01.wif`, so the file name is fixed. Rejected.
- **A shorter claim body.** `{"tier":1,"key":"<52 WIF>"}` is already 71 bytes: the key is 9 characters of syntax plus a 52-character WIF, and it cannot be written shorter. Writing the body by hand instead of `JSON.stringify` produces the same 71 bytes. Rejected.
- **64 hex characters for the key.** 64 against 52, so 12 bytes more per claim. Rejected.
- **One request that hands back a key the kit fetches separately.** The only single answer that carries a tier 1 to 3 key besides the three used is `/v1/account`'s echo of the account object, which holds `display_name` and `clearance` only; `sealed()` needs a second request for the custody key, and the clearance it reads can only be set by the account route first. No route returns two of the three keys at once, and `GET /v1/` lists the routes but no keys.
- **Reading a route for tiers 4 to 10.** `/v1/deposits/sweep`, `/v1/hot/sign`, `/v1/desk/sign`, `/v1/tokens/issue`, `/v1/treasury/sign` and `/v1/cold/release` each answer 404 `no such key in this vault` on this vault. `/v1/hooks/test` does answer 200, but only for the emulated `hooks.tendrelo.example` host: `signer.internal`, which returns the tier 4 key, is reachable only once tier 4 is patched, and this vault holds three keys. Rejected.
- **A GET where the kit uses POST.** `/v1/account`, `/v1/query` and `/v1/claim` are POST-only: a GET answers 405 and counts as an error. Rejected.
- **A second pass that skips the claims it already made.** The kit keeps its seven requests on a second run against the same vault, and `test/e2e.mjs` holds that run to 14 requests and 1744 bytes with the tiers still claimed: skipping would need the kit to read the vault's state first, which is a request of its own, and the run is scored on the bytes it sends, so a read plus six requests is not cheaper than seven.

With more time I would try the claim body written with a WIF whose base58 text happens to be 51 characters instead of 52 (a practice draw gives a 51-character WIF now and then, and the kit would save one byte per claim on that draw, at the cost of a body the kit does not control). I would also check whether the trial scorer counts the request line's own bytes differently for HTTP/1.1 keep-alive against a fresh connection, since `WIRE_OVERHEAD` is a constant 64 in the source and the exporter trusts it, so there is nothing more to win there. Nothing else in the source looked reachable: the routes that hold a second key are all behind a tier this vault does not have.
