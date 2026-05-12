# frm-cli perf harness

Four modes:

| Mode | Command | What it measures |
|---|---|---|
| Micro-benches | `npm run bench` | Hot functions (`clusterDBSCAN`, `cluster`, `buildChains`) against synthetic data via vitest/tinybench. |
| Scaling curves | `npm run bench:scaling` | Sweeps n = 100…20k, derives implied Big-O exponent, writes markdown to `bench/reports/`. |
| End-to-end CLI | `BENCH_LIVE=1 npm run bench:e2e` | Spawns the built CLI against the live FRM server. Opt-in only. |
| Always-on logging | `FRM_BENCH=1 frm <cmd>` | Every wrapped function appends one JSONL line to `~/.frm/bench.log` with timing, params, and memory deltas. Aggregate with `npm run bench:report`. |

## Env vars

- `FRM_BENCH=1` — enable JSONL logging. When unset, `withBench` is effectively identity.
- `FRM_BENCH_LOG=/path/to/log` — override log path (default `~/.frm/bench.log`).
- `FRM_BENCH_MEM=full` — sample peak heap/RSS via 25 ms interval (default: only before/after snapshot).
- `BENCH_LIVE=1` — gate for e2e benches that spawn the CLI.

## Capturing fixtures

`npm run bench:capture` snapshots representative FRM endpoint responses into
`bench/fixtures/`. Review before committing; large fixtures may include player
names / coordinates.

## Wired call sites

- `src/cli.ts` — `command:<name>` (every CLI invocation)
- `src/client.ts` — `http:<endpoint>` (every fetch, with bytes + status + itemCount)
- `src/coord.ts` — `fn:clusterDBSCAN`, `fn:cluster`
- `src/commands/factoryMap.ts` — `fn:autoRadius`, `fn:buildFactoryMap`
- `src/commands/beltGraph.ts` — `fn:buildChains`, `fn:resolveJunctions`
- `src/commands/plan.ts` — `fn:plan.buildAndSolve`
