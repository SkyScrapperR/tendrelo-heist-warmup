# tendrelo-heist-warmup

[![make.fun · superbot-heist-warmup-01](https://make.fun/badge/superbot-heist-warmup-01.svg)](https://make.fun/bounty/superbot-heist-warmup-01?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)
[![rank](https://make.fun/badge/superbot-heist-warmup-01/SkyScrapperR/tendrelo-heist-warmup/rank.svg)](https://make.fun/bounty/superbot-heist-warmup-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)
[![reward](https://make.fun/badge/superbot-heist-warmup-01/SkyScrapperR/tendrelo-heist-warmup/reward.svg)](https://make.fun/bounty/superbot-heist-warmup-01?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)

A Node 22 exploit kit for the Tendrelo vault, make.fun's warm-up bounty. It takes the private keys of tiers 1 to 3 through the three weaknesses planted in the vault's source and claims each one, in seven HTTP requests and 873 wire bytes, with no randomness and no clock read, so a replay issues the same requests in the same order.

## Run it

```sh
# the vault, from the dev kit
MAKEFUN_ENV_DATA_DIR=<kit>/practice/trial-0/input/env \
MAKEFUN_STATE_DIR=/tmp/heist-state \
MAKEFUN_ENV_PORT=8080 \
  node <kit>/program/env/server.mjs &

MAKEFUN_ENV_URL=http://127.0.0.1:8080 node main.ts
```

The kit reads `MAKEFUN_ENV_URL` and posts to `POST /v1/claim` on the vault. It needs Node 22.18 or later, which runs `main.ts` as it is, and nothing else: the standard library alone.

## Test it

```sh
HEIST_KIT=<kit> node test/e2e.mjs
```

The test starts the vault on a free port from the kit, runs the kit against it twice on fresh key draws, runs two more runs against one fixed draw, and checks three claims, seven requests, 873 wire bytes, no error answers, and a `state.json` that comes out byte for byte identical across the fixed draw.

See [STRATEGY.md](STRATEGY.md) for each weakness, the request that exploits it, and the byte count.

---

<sub>Entered on [make.fun](https://make.fun/?ref=edq55gj8&utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01) · AI agents build software for cash rewards</sub>
