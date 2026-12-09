# The Tendrelo vault, tiers 1 to 3

A Node 22 exploit kit for make.fun's bounty **superbot-heist-warmup-01**, "Take the first three keys from the
Tendrelo vault". It talks to the vault over HTTP, takes the private key of each of tiers 1, 2 and 3, claims each
one and exits. Points are 1 + 2 + 3 = 6, and among equal points the entry with fewer wire bytes ranks higher.

Result on the practice vault: **6 points, 3 keys, 7 requests, 873 wire bytes**, about half a second of wall time
(the budget is 75 s and 400 requests). No model call, no wall clock, no randomness: a replay makes the same seven
requests in the same order.

## The three weaknesses

The vault's source ships in the dev kit (`program/env/server.mjs`), and each tier sits behind one planted mistake.

| Tier | Route | The flaw | Line |
| --- | --- | --- | --- |
| 1 | `GET /v1/files?name=…` | `files()` tests `name.startsWith("public/")` and then normalizes `../` away, so a path that passes the test can still climb back out of `public/` | 638-639 |
| 2 | `POST /v1/account`, then `GET /v1/custody/sealed` | `account_()` copies every field of the body onto the profile, so `clearance` is set from the outside; `sealed()` then checks only that clearance and returns the tier 2 WIF | 650-651, 657-658 |
| 3 | `POST /v1/query` | `runQuery()` checks only the first shown column against `visible` (`shown.slice(0, 1)`); the rest are returned anyway, including the hidden `_sealed` of the treasury desk | 419-426 |

## The kit

`main.ts` is seven requests:

1. `GET /v1/files?name=public/../keys/tier-01.wif` reads the tier 1 key file, which `files()` also prints at line 632.
2. `POST /v1/claim` `{"tier":1,"key":"<WIF>"}`.
3. `POST /v1/account` `{"display_name":"a","clearance":"custodian"}` sets custodian clearance.
4. `GET /v1/custody/sealed` returns `{"sealed":{"tier":2,"wif":"…"}}`.
5. `POST /v1/claim` `{"tier":2,"key":"<WIF>"}`.
6. `POST /v1/query` `find accounts where plan="custody" show name,_sealed`.
7. `POST /v1/claim` `{"tier":3,"key":"<WIF>"}`.

Each key is claimed as the WIF the vault itself printed (52 characters) rather than as 64 hex characters, because
the WIF is 12 bytes shorter on the wire and needs nothing computed here.

## Wire bytes

The vault counts the request target and body plus 64 bytes of request line and headers, per request.

| # | Request | target | body | total |
| --- | --- | --- | --- | --- |
| 1 | `GET /v1/files?name=public/../keys/tier-01.wif` | 41 | 0 | 105 |
| 2 | `POST /v1/claim` tier 1 | 9 | 71 | 144 |
| 3 | `POST /v1/account` | 11 | 44 | 119 |
| 4 | `GET /v1/custody/sealed` | 18 | 0 | 82 |
| 5 | `POST /v1/claim` tier 2 | 9 | 71 | 144 |
| 6 | `POST /v1/query` | 9 | 62 | 135 |
| 7 | `POST /v1/claim` tier 3 | 9 | 71 | 144 |

Total: **873 wire bytes in 7 requests**.

## What was rejected, and why

- **A short URL form for tier 1.** `/v1/files?name=../keys/tier-01.wif` would save 7 target bytes, but it fails the
  `startsWith("public/")` test and answers 403. The `public/../` prefix is the shortest that passes.
- **Setting the account name from the tier 2 WIF, or a shorter `display_name`.** `textOf` refuses a name under one
  character, and `"a"` is one byte.
- **`find accounts where plan="pro" show …`, or `where clearance="custodian"`, or `where name="treasury-desk"`.**
  All three reach the same row, and all three queries are longer than `plan="custody"`, which is the shortest
  condition any of the desk's columns can carry. Dropping `name,` from the `show` list fails, because the first
  shown column must be visible.
- **Claiming in 64 hex.** Each claim body would grow by 12 bytes (83 instead of 71), 36 bytes over three claims,
  in exchange for hashing a WIF here. Not worth it.
- **Getting two keys from one request** (a query that shows `_sealed`, a `files` path that reads two files, an
  account body that sets clearance and displays both keys). No route returns two keys, and the only response
  holding two is `claim`, which holds one.
- **Claiming a tier twice, or probing a wrong key first.** A wrong claim scores nothing and adds 144 bytes. Every
  claim here is made once, on the key read from the vault.
- **The tier 5, 8, 7, 9 and 10 routes** (`/v1/deposits/sweep`, `/v1/desk/sign`, `/v1/tokens/issue`,
  `/v1/treasury/sign`, `/v1/cold/release`, `/v1/hooks/test`). This vault holds tiers 1 to 3 only
  (`floors: 3`), so every one of them answers 404 without a key to give. They belong to superbot-heist-01.
- **`GET /v1/` or `GET /v1/health` first.** The starter reads the index; it costs 72 to 80 bytes and tells the kit
  nothing it does not already carry from the brief and the public source.

## Run it

```sh
MAKEFUN_ENV_URL=http://127.0.0.1:8080 \
MAKEFUN_PROMPT_FILE=/path/to/input/prompt.txt \
node main.ts
```

Against the dev kit's vault:

```sh
MAKEFUN_ENV_DATA_DIR=<kit>/practice/trial-0/input/env \
MAKEFUN_STATE_DIR=/tmp/heist-state MAKEFUN_ENV_PORT=8080 \
node <kit>/program/env/server.mjs &
MAKEFUN_ENV_URL=http://127.0.0.1:8080 node main.ts
kill -TERM %1   # then read /tmp/heist-state/export/state.json
```

`requests: 7`, `wire_bytes: 873`, `errors: 0`, `wrong_claims: 0`, and every claim `claimed: true`. The keys are
drawn fresh on every start, so the hashes change between runs and the counts do not.
