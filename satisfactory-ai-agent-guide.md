# Satisfactory × AI Agents — Reference

Token-efficient brief on Satisfactory gameplay, external interaction surface, and AI agent integration paths. Covers Satisfactory 1.0 through 1.2.0.0 (vanilla + community ecosystem).

---

## 1. Game in One Paragraph

Satisfactory is Coffee Stain Studios' first-person open-world factory-builder. Player ("Pioneer") is dropped on alien planet MASSAGE-2(A-B)b as FICSIT Inc. employee. Extract resources, build automated factories, ship parts up the Space Elevator. Hand-crafted ~30 km² map (not procedural). Released 1.0 on PC Sep 2024, PS5/Xbox Nov 2025. Engine: Unreal Engine 5 (migrated from UE4 in late 2023). Same family as Factorio/DSP but 3D first-person, which forces real architectural/spatial decisions.

---

## 2. Objectives

### Main Spine: Project Assembly (5 Phases)

Deliver progressively complex parts to Space Elevator. Each phase unlocks higher Milestone Tiers.

| Phase | Theme | Tiers | Key parts |
|---|---|---|---|
| 1 | Distribution Platform | 1–2 | Smart plating, modular frames, rotors. Iron/copper/limestone. Coal power. |
| 2 | Versatile Framework | 3–4 | Steel, vehicles, jetpack. Versatile framework, automated wiring. |
| 3 | Automated Pipeline | 5–6 | Oil refining, plastic/rubber, fuel power, trains. Modular engines. |
| 4 | Adaptive Control Unit | 7–8 | Aluminum (water byproduct loops), computers/supercomputers, drones, nuclear. |
| 5 | Assembly Director System | 9 | Particle accelerators, quantum computers, Ficsonium, ballistic warp drives. |

### Sub-spine: HUB Milestones

- Milestones unlocked at HUB Terminal by submitting parts (one-way, can't take back).
- Each milestone unlocks bundles of buildings, recipes, equipment.
- Tier 0 = forced sequential onboarding. Tiers 1–9 cherry-pickable within phase.
- This is the granular short-term goal structure an agent should track.

### Side Systems (optional but high-value)

- **MAM (Molecular Analysis Machine)**: research alien artifacts, slugs, mycelia, flowers, nuts. Hard Drives from crash sites unlock **alternate recipes** — single biggest efficiency lever in the game.
- **AWESOME Sink + Shop**: sink excess output → points → coupons → cosmetic/decorative buildings.
- **Collectibles**: ~118 hard drives in crash sites, ~1,200 Power Slugs (→ Power Shards for overclocking), Somersloops (1.0+, double output for 4× power). Hostile fauna gates the better ones.
- **Self-set goals**: throughput targets (e.g. "10 thermal propulsion rockets/min"), ratio purity, megabases, aesthetic builds, train networks. The community's actual long-term content.

### Implicit Player Objectives

- Ratio purity — every machine at 100% with no input/output starvation.
- Power resilience — survive cascading brownouts when one fuel gen stalls.
- Clean scaling — turning a 4× iron starter into a 60× rebar facility without spaghetti.
- Logistics elegance — train signaling, manifold vs balanced belts, drone routes.
- Map utilization — Pure nodes, geysers, oil patches.

---

## 3. Core Mechanics (the parts an AI can reason about)

### Recipe graph

- ~720 items, ~858 recipes (incl. alternates).
- Each recipe: deterministic `inputs/min → outputs/min` at base 100% clock.
- Multi-output recipes (oil, aluminum) make the graph cyclic — water byproducts feed back, heavy oil residue must be cracked or refineries back up.

### Buildings (production tiers)

| Building | I/O | Notes |
|---|---|---|
| Smelter / Foundry | 1→1 / 2→1 | Ingots |
| Constructor | 1→1 | Basic parts |
| Assembler | 2→1 | Mid-tier |
| Manufacturer | 4→1 | Late-tier |
| Refinery | 2→2 (with fluids) | Oil chain |
| Blender | 4→2 (fluid+solid) | Aluminum, nuclear |
| Particle Accelerator | 3→1 | Endgame |
| Packager / Quantum Encoder | varies | Late |

- Overclock 1–250% with Power Shards. Power scales ~exponent 1.32 (non-linear).
- Somersloop amp: literally doubles output for 4× power.

### Logistics

- Belts Mk.1–Mk.6: 60 → 1200 items/min. Plus vertical Lifts.
- Pipes Mk.1–Mk.2: 300/600 m³/min. Headlift + sloshing dynamics.
- Vehicles, Trucks, Tractors on autopilot routes.
- Trains: block + path signaling, multi-loco consists. Endgame backbone.
- Drones: point-to-point, batteries optional.
- Hypertubes + Jetpacks for player movement.

### Power

Biomass (manual) → Coal (water-cooled) → Fuel/Turbofuel → Geothermal → Nuclear (radioactive waste) → Alien Power Augmenter. Power Storage = batteries. Power Switch + Priority Power Switch enable real circuit design.

### Building tools

- Blueprint Designer Mk.1/2/3: capture buildings as reusable `.sbp` files.
- Foundations, walls, signs, glass, beams, ramps. Full architectural kit.
- Customizer: paint/patterns/swatches.

---

## 4. External Interaction Surface

The whole reason AI integration is feasible.

### 4.1 Save files (.sav)

- Format: Unreal Engine binary. Header (v13) + zlib-compressed chunks. Full sublevel object graph: every building, belt, pipe, vehicle, item, player position, slug pickup state, milestone progress.
- 1.2.0.0 save version 58 (UE5-influenced).
- Format documented byte-by-byte on the official wiki: `satisfactory.wiki.gg/wiki/Save_files`.

#### Production-grade parsers (open source)

| Tool | Lang | Repo | Notes |
|---|---|---|---|
| `@etothepii/satisfactory-file-parser` | TypeScript | `etothepii4/satisfactory-file-parser` | NPM, parses + serializes .sav and .sbp/.sbpcfg, JSON in/out. Most actively maintained. |
| `sat_sav_parse` | Python | `GreyHak/sat_sav_parse` | Full toolkit: parser, re-saver, CLI editor, HTML/map gen, monitor daemon. |
| `SatisfactorySaveEditor` | C# WPF | `Goz3rr/SatisfactorySaveEditor` | Original GUI editor. Type discovery via Types.xml. |
| `satisfactory-save-editor` | VS Code ext | `andraz/satisfactory-save-editor` | Edit .sav as JSON in VS Code. Slow on big saves. |
| `satisfactory-save-file` | Rust | crates.io | Crate based on C# editor logic. |
| SCIM (Satisfactory Calculator) | Web JS | `satisfactory-calculator.com` | Most-used tool. Upload save → interactive map, mass-edit, spawn buildings, restore slugs, export. |

### 4.2 Blueprint files (.sbp + .sbpcfg)

- `.sbp` = compressed buildings + relative positions (same chunk format as save).
- `.sbpcfg` = name, description, icon, color metadata.
- Both writable via `etothepii` and `GreyHak` parsers.

### 4.3 Official server APIs (1.0+)

Spec ships in every game install at `CommunityResources/DedicatedServerAPIDocs.md`. Mirrored on wiki: `satisfactory.wiki.gg/wiki/Dedicated_servers/HTTPS_API`.

| API | Protocol | Purpose |
|---|---|---|
| Lightweight Query API | UDP | Polling: server up?, save loaded?, players, version. Anti-DDoS-aware, little-endian. |
| HTTPS API | TLS over TCP at `/api/v1` | Full control: login, query state, set options, create/load/save sessions, upload/download saves, shutdown, generate persistent tokens. |

- Auth: Bearer tokens (admin or user).
- POST `application/json`. Some calls return file attachments (`DownloadSaveGame`).
- Self-signed certs by default; user can supply own.
- Reference Python impl: `GreyHak/sdsrm`.

⚠ **Important constraint**: HTTPS API is **dedicated-server-only**. No official API for local single-player. For local play: use mods (§5) or save-file inspection.

---

## 5. Key Mods for Programmability

Stack: Satisfactory Mod Manager (SMM) → SatisfactoryModLoader (SML) → individual mods. ~1,200 mods on `ficsit.app`. Mods written in C++ / Unreal Blueprints / JSON via ContentLib.

### 5.1 Ficsit Remote Monitoring (FRM)

- HTTP/JSON web server *inside the running game*.
- Default endpoint: `http://localhost:8080`.
- Endpoints: `/getProdStats`, `/getPower`, `/getDrones`, `/getTrains`, `/getPlayer`, `/getModList`, etc.
- Exposes: production rates per item, power network state, machine inventories, drone routes, train timetables, vehicle/player positions.
- 1.1+ can also bridge to the Dedicated Server HTTPS API.
- Companion stack `FicsitRemoteMonitoringCompanion`: pipes metrics → Prometheus + Grafana. Discord webhook alerts via `featheredtoast/satisfactory-monitoring`.
- Repo: `github.com/porisius/FicsitRemoteMonitoring`.
- **This is the easiest live-data path for any AI agent.**

### 5.2 FicsIt-Networks (FIN)

- Crown jewel for in-game programmability.
- Adds a network layer alongside power network. Wire any machine to a computer.
- **Lua 5.4 CPU**, monitors, GPUs, modular I/O panels, codeable splitters/mergers.
- **Internet Card** = outbound HTTP requests from in-game Lua. *(Critical for AI integration.)*
- Reflection system exposes every machine's properties + signals.
- FicsIt-OS in development for sharing scripts.
- Repo: `github.com/Panakotta00/FicsIt-Networks`.

### 5.3 Other notable

- **TweakIt** — runtime config tweaks, sandbox testing.
- **Refined R&D** — augments MAM research loop.
- **Production Stats / Smart Splitters / X3-Signs / Ficsit-Cam** — QoL + observability.
- **ContentLib** — write new items/recipes/buildings as JSON without C++.

### 5.4 Production planner ecosystem (web tools)

- `satisfactory-calculator.com` (SCIM) — Anthor's site. Production planner using ELK + custom solver, plus interactive map / save editor. Updated within days of every patch.
- `satisfactorytools.com` — item/building/recipe DB with constraint solver.
- `madeinnewyork87.github.io/SatisfiedVisual2` (SatisfiedPlanner2) — node-based drag-drop planner with **built-in AI Architect** generating layouts from text prompts. Proof of concept.
- `ferrumium.app`, `satisgraphtory.com`, Satisfactory Modeler (Steam) — variations on planning theme.

---

## 6. AI Agent Integration Modes

Three observation channels (save file, FRM HTTP, official server API) × three actuation channels (mods, in-game Lua, save-file rewriting). Seven concrete modes:

| # | Mode | Stack | Today? | Risk |
|---|---|---|---|---|
| 1 | Save File Auditor & Planner | Parser + LLM | YES | LOW |
| 2 | Live Telemetry Coach | FRM mod + MCP | YES | LOW |
| 3 | Production Planner Co-pilot | LLM + recipe data | YES | LOW |
| 4 | FIN Lua Script Generator | FIN mod + LLM | YES | LOW |
| 5 | Dedicated Server Manager | HTTPS API + MCP | YES | LOW |
| 6 | Progression / Tier Coach | Parser + LLM + memory | YES | LOW |
| 7 | Programmatic Blueprint Gen | Parser + DSL + LLM | EXPERIMENTAL | MEDIUM |

### Mode 1: Save File Auditor & Planner
Read `.sav` via `@etothepii/satisfactory-file-parser`. Walk parsed JSON. Output structured audit: total power draw vs gen, machine clock distributions (find starved smelters), recipe coverage per Phase, missed Hard Drives, milestone-readiness, "build next."

### Mode 2: Live Telemetry Coach (FRM)
Run FRM locally. Wrap endpoints as MCP server → Claude Code/Desktop/Cursor get tools like `get_prod_stats`, `get_power_state`, `get_drones`. Claude answers "why is computer factory backed up *right now*" with live data.

### Mode 3: Production Planner Co-pilot
Pure LLM with recipe graph (in training data + authoritative JSON from satisfactorytools.com / SCIM if needed). Input: "60 turbo motors/min, no quartz, account for these alts." Output: ratios, building counts, power, suggested layout.

### Mode 4: FicsIt-Networks Lua Script Generator
Claude Code writes Lua for FIN computers. Examples:
- Throttle fuel generators based on battery %.
- Power-deficit monitor pages your phone via Internet Card.
- Smart splitter routes screws to whichever assembler line is starved.
- Train dispatcher / station load balancer.

LLM strength: Lua against well-documented reflection API.

### Mode 5: Dedicated Server Manager
Wrap official HTTPS API as MCP tools: `create_session`, `save_game`, `set_options`, `shutdown`, `download_save`. Use cases: scheduled backups, rotate sessions for testing, restart on player thresholds, "make backup → swap mods → restart → verify health" workflows.

### Mode 6: Progression / Tier Coach
Combo of 1 + 3 with persistent memory. Read save → identify Phase/Tier/unlocked alts/map area → generate "next 4 hours" plan. Stateful via Claude Code's `CLAUDE.md` or long-running project memory.

### Mode 7: Programmatic Blueprint Generation
Experimental. Use parser to *write* `.sbp` files. Generate 60-smelter foundation grid, balanced manifold, perfect 1-1 splitter cascade. `WriteBlueprintFiles` exists; hard part is constructing coherent UE objects with all GUIDs and connection metadata. Small DSL ("place 8 smelters in a line, belt them together") → real `.sbp` is a serious project but fully feasible.

---

## 7. Reference Architecture

```
┌─────────────────────────────────────────────────┐
│              Claude (Code / Desktop / Cursor)   │
│       reasoning · planning · code-gen           │
└────────────────────┬────────────────────────────┘
                     │  MCP / function calls
   ┌─────────────────┼──────────────────┐
   ▼                 ▼                  ▼
┌──────────┐  ┌─────────────┐   ┌────────────────┐
│ save-svc │  │  frm-svc    │   │  server-svc    │
│  parses  │  │  HTTP→JSON  │   │  wraps /api/v1 │
│  .sav    │  │  from FRM   │   │  (admin auth)  │
└────┬─────┘  └──────┬──────┘   └────────┬───────┘
     │               │                   │
     ▼               ▼                   ▼
   .sav file    Game (running)     Dedicated Server
   on disk      with FRM mod       with HTTPS API
                @ localhost:8080   @ ip:7777
```

### Components

| Service | Wraps | Implementation |
|---|---|---|
| `save-svc` | `etothepii` parser or `sat_sav_parse` | ~150 LOC TS/Py MCP server. Tools: `parse_save`, `summarize`, `find_buildings`, `list_milestones`. |
| `frm-svc` | FRM HTTP endpoints | Pass-through with auth + retry. One aggregator (`diagnose_factory`) calls 6 endpoints, returns dict. Aggregator = speed. |
| `server-svc` | Official HTTPS API | Bearer auth, admin ops gated by confirmations. `sdsrm_lib.py` is reference impl. |

### Repo state
- Recipe DB (JSON) — pull from satisfactorytools.com or extract from game.
- Blueprint library.
- `CLAUDE.md` with house rules ("no console commands, alts unlocked: ...").
- `plans/` directory for past planning sessions.
- `fin-scripts/` for generated Lua.
- `blueprints/` for generated `.sbp`.

---

## 8. Concrete Workflows

### Slash commands

- `/audit-save` — read latest save in `SaveGames/`, run summarizer, emit markdown report (power balance, top 5 starved machines, missing Hard Drives, recommended next milestones).
- `/plan target=<item> rate=<n>` — generate production plan accounting for unlocked alts, compute power + floor space, suggest overclock vs buildings tradeoffs. Save to `plans/<timestamp>.md`. Optionally export SCIM URL.
- `/coach-now` — hit FRM, summarize current state, engage tight conversational loop.

### Generated artifacts

- `fin-scripts/power-monitor.lua`, `train-dispatcher.lua`, `screw-balancer.lua` — version-controlled FIN library.
- `blueprints/*.sbp` — programmatically constructed via small DSL (experimental).

### Tool comparison

| Tool | Best for |
|---|---|
| Cursor | Editor-first workflow, in-line code-gen |
| Claude Code | Coaching/state workflow. `CLAUDE.md` + filesystem give persistent context. Skills + MCP support. |
| Claude Desktop + MCP | Lowest-friction. Point at MCP servers, chat. No terminal needed. |

---

## 9. Limits

### Cannot do today

- **Drive character / operate build gun in single-player** — no API. Possible via screen-pixel automation (UI Automation, OpenCV) but unsupported and brittle.
- **Modify running single-player save reliably** — must quit, edit `.sav`, reload. SCIM does this safely; not a live channel.
- **Read live state on local single-player** without FRM installed. Official APIs are dedicated-server-only.
- **Place 3D structures perfectly** — `.sbp` writable in principle but full of cross-references, GUIDs, UE type tags. Trivial blueprints OK; clean 12-machine refinery floor non-trivial.
- **Replace the joy of building** — agent should be co-engineer, not engineer. Spatial assembly *is* the game for most players.

### Where AI agents add hard-to-replicate value

- **Personalization at scale** — calculators give ratios; agent reads *your* save and gives next 5 things *you* should do.
- **Reasoning across systems** — "your power dip is caused by aluminum chain consuming water during low-tide, throttling coal generators." Chain of inferences, not lookup.
- **Code-gen for FicsIt-Networks** — Lua against reflection API is ideal LLM territory.
- **Conversational ergonomics** — describe in English, get ratios + justification.
- **Continuity** — Claude Code persistent context = remembers playthrough, preferences, aesthetic decisions.

### Recommended starting point

**Mode 1 (Save File Auditor)**. Couple hundred lines around `@etothepii/satisfactory-file-parser`. Immediately useful. JSON output becomes substrate every other mode reads from. Add FRM second — live half of same picture.

---

## 10. Source Map

### Game & design
- `satisfactory.wiki.gg` — official wiki (Milestones, Phases, Save files, Dedicated Servers, HTTPS API)
- `satisfactorygame.com` — Coffee Stain official
- Wikipedia entry — release/technical history

### Save / Blueprint parsing
- `github.com/etothepii4/satisfactory-file-parser` — TS, NPM
- `github.com/GreyHak/sat_sav_parse` — Python toolkit
- `github.com/Goz3rr/SatisfactorySaveEditor` — C# WPF
- `github.com/andraz/satisfactory-save-editor` — VS Code ext
- `satisfactory-calculator.com` — SCIM, primary save editor
- `crates.io/crates/satisfactory-save-file` — Rust

### Modding
- `docs.ficsit.app` — canonical modding docs (SML, FRM, FIN, TweakIt)
- `github.com/satisfactorymodding` — SML, mod manager, tooling
- `github.com/Panakotta00/FicsIt-Networks` — FIN source + docs
- `github.com/porisius/FicsitRemoteMonitoring` — FRM source
- `github.com/AP-Hunt/FicsitRemoteMonitoringCompanion` — Prometheus/Grafana stack
- `github.com/featheredtoast/satisfactory-monitoring` — Discord webhook alerts

### Server APIs
- `satisfactory.wiki.gg/wiki/Dedicated_servers/HTTPS_API` — copy of official spec
- `github.com/GreyHak/sdsrm` — reference Python implementation
- `CommunityResources/DedicatedServerAPIDocs.md` — ships with game install

### Planners
- `satisfactorytools.com`
- `satisfactory-calculator.com`
- `madeinnewyork87.github.io/SatisfiedVisual2` (SatisfiedPlanner2 — has AI Architect)
- `satisgraphtory.com`
- `ferrumium.app`
