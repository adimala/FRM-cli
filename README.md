> **Note:** This project is purely coded by AI, and its usage is intended for agentic AI.

# satisfactory-ai

An AI co-engineer for [Satisfactory](https://www.satisfactorygame.com/) — Coffee Stain Studios' first-person factory-builder set on an alien planet, where you automate the production of increasingly complex parts to ship through a Space Elevator.

This repo is the toolbelt the AI uses to **observe, advise, and point** at things in a live game. It does not build factories for you — the player still places every belt and machine. The AI's job is to read the game state, diagnose problems, and tell you where to look.

## What's in here

- **`frm-cli/`** — a TypeScript CLI (`frm`) that wraps the [Ficsit Remote Monitoring](https://ficsit.app/mod/FicsitRemoteMonitoring) HTTP API. FRM is a community mod, installable on a dedicated server, that exposes live telemetry — power circuits, production stats, factory inventories, train state, player positions, resource nodes, and more — as JSON. `frm` produces JSON suitable for piping into `jq` or `ConvertFrom-Json`, plus higher-level analyses (status snapshot, bottleneck classifier, factory-zone clustering, hypertube planner).
- **`.claude/skills/`** — workflow recipes the AI invokes when a player asks a recognizable question. Examples: `triage-starvation` (walk back from a stalled machine to its root cause), `belt-trace` (follow a conveyor through smart-splitter rules), `power-audit` (diagnose brownouts and fuse trips), `train-debug` (find the signal blocking a stuck train), `find-and-ping` (resolve "where is X?" and drop a world ping at the answer), `coach-now` (one-shot factory health check).
- **`.claude/commands/audit-save.md`** — a slash command for offline `.sav`-file analysis via the sibling `save-parser` repo (out of scope here; gitignored).
- **Documentation** — `CLAUDE.md` is the entry point for the AI; `agents-old-context-for-ai.md` covers the co-engineer role and house rules; `frm-api-reference.md` and `frm-api-undocumented.md` document the FRM endpoints; `frm-cli-capability-roadmap.md` is the source of truth for what's shipped and what's next; `satisfactory-ai-agent-guide.md` covers gameplay mechanics and the broader mod ecosystem.

## How it's used

Two integration modes:

1. **Live Telemetry Coach** — the AI runs `frm` against the dedicated server and answers in-the-moment questions ("how's the factory?", "why is my plastic line at 30%?", "where's the nearest unlooted hard drive?"). It can broadcast (`frm chat`) and drop world pings (`frm ping`) so all players see the call-out, but that's the limit of write actions.
2. **Save File Auditor** — for offline forensics or pre-session reviews, the sibling `sav` CLI parses `.sav` files. Out of scope for this repo, invoked via the `/audit-save` slash command.

## Quick start

```sh
# Install the CLI globally on $PATH
cd frm-cli
npm install
npm run build
npm install -g .

# Point it at a running FRM-equipped Satisfactory server
# (FRM is a mod — install it on the dedicated server first)
export FRM_URL="http://your-server:8080"
export FRM_TOKEN="<server bearer token>"   # if your FRM is auth-gated

# One-shot factory snapshot
frm status

# What's bottlenecked?
frm bottlenecks

# Where's the nearest crash site?
frm get getDropPod | frm coord nearest --from me --top 1

# Tell everyone the smelter line just came back online
frm chat "Steel back up — go check ingot buffer"
```

Every subcommand has `--help`. The full menu lives in `frm-cli-capability-roadmap.md` under "What's been implemented".

## Coordinates

All FRM and save-file output uses Unreal Engine centimeters with `+X = East`, `+Y = South`, `+Z = Up`. Compass headings (used by `frm hypertube`, `frm ping-heading`) follow `0° = North, 90° = East, 180° = South, 270° = West`. Use the `frm coord` subcommands for distance, nearest, and bbox math — don't roll your own.

## Conventions and gotchas

- **`powerConsumed < 1 MW` on an industrial building = idle, not unpowered.** Standby draw is ~0.1 MW. Check `frm power` for actual fuse trips before claiming an outage.
- **Aggregate `production > consumption` does not mean every consumer is fed.** A starved machine can hide behind system-wide surplus when distribution is broken. Use `frm input-check` for per-machine truth.
- **`productivity == 0%` on a configured machine is usually a connection issue** (missing belt, smart-splitter misroute), not chain-deep starvation. Run `frm input-check` first.
- **`/getTrains` and `/getTrainSignals` can crash the FRM server under load.** Use `frm trains-health` (single composite call) instead of polling.
- **Save files (`.sav`) are gitignored.** They contain server and player metadata.

## Status

Pre-1.0. Baseline + Tiers A–F of the [capability roadmap](./frm-cli-capability-roadmap.md) are shipped. Tier 4 (proactive polling alerts) is deferred until the read surface is wider.

## License

Unlicensed for now — personal project. The Ficsit Remote Monitoring mod and Satisfactory itself are the work of their respective authors.
