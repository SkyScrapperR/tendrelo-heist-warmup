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
| 6 | `POST /v1/query` `{"q":"find accounts where plan=\"custody\" show name,_sealed"}` | 9 | 62 | 135 |
| 7 | `POST /v1/claim` `{"tier":3,...}` | 9 | 71 | 144 |
| | **total** | **106** | **319** | **873** |

The vault's own transcript for a run adds up to the same 873 (`requests: 7`, `wire_bytes: 873`), and `test/e2e.mjs` asserts both numbers.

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
