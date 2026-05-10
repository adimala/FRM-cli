---
name: hypertube-plan
description: Plan a hypertube cannon between two locations in Satisfactory. Use when the user asks "build a hypertube cannon to X", "how do I cannon from A to B", "fastest way to get from X to Y", "how many entrances to reach Z", "launch me to X", or anything involving hypertube travel between factories. Computes approximate entrance count, launch angle, and heading; pings the launch origin and predicted landing.
model: inherit
effort: medium
---

# hypertube-plan

Plan a hypertube cannon. Co-engineer scope: advise + ping launch and landing. Player constructs.

## What the calculator returns

Just three numbers:
- **Entrances** (approximate, snapped to integer)
- **Launch angle** (snapped to a buildable increment, default 5°)
- **Heading** (snapped to Ctrl-rotate increment, default 10°)

Plus distance + elevation delta as input context. The math is a planning estimate; real launches drift ±10%+ due to the FPS-dependent UE physics underlying hypertube cannons.

## Background

- Velocity per N entrances: `v = 12.3951 × 1.203^N` (m/s)
- Distance @ 45° flat: `d = 16.6356 × 1.4108^N`
- Variable angle: `d = v² · sin(2α) / 11.76`
- Max open entrances: 17 (overshoots map past that; enclosed cannons can exceed)
- Construction: entrances 4 m apart on the launch line (= half-foundation), each entrance powered separately, supports every 100 m of tube. The launch angle is set by the END SUPPORT's position; canonical builds use **30°** or **45°**.

## Workflow

1. **Resolve endpoints.** Both `<from>` and `<to>` accept `me`, a player name, a factory-zone id/label (from `frm factory-zones`), or `x,y[,z]` coords. If the user gives a vague name and multiple zones match, ask once.

2. **Run:**
   ```
   frm hypertube plan <from> <to>
   ```

3. **Report** entrances + angle + heading + distance + elevation delta in one short reply. Always include the FPS caveat. Mention pings are at launch + landing.

Flags:
- `--snap-angle <deg>` — angle increment (default 5°). Use `--snap-angle 45` to force a canonical 45° build.
- `--snap-heading <deg>` — heading increment (default 10°, matches Ctrl-rotate). Use `--snap-heading 1` for fine alignment, `--snap-heading 90` for cardinal-only.
- `--max-entrances N` — cap (default 17).
- `--no-ping` — skip pings, just print.
- `--g <value>` — recalibrate effective gravity after in-game testing.

## Pure-math asks (no ping, no resolve)

- "How far does N entrances launch me?" → `frm hypertube distance --entrances N [--angle DEG]`
- "How many entrances to reach M meters?" → `frm hypertube entrances --distance M`
- "What angle do I need for N entrances to reach M?" → `frm hypertube angle --entrances N --distance M`
- "How fast does N entrances launch me?" → `frm hypertube velocity --entrances N`

Heading convention: **0° = North, 90° = East, 180° = South, 270° = West.**

## Don'ts

- Don't claim exact landing accuracy — always include the FPS caveat.
- Don't suggest >17 entrances for an open cannon.
- Don't ping unprompted.
- Don't size the build beyond entrance count + angle + heading. Foundation strip, support placement, and power hookup are the player's job.

## Example

User: "Build a hypertube cannon from where I'm standing to the iron zone in the south."

```
$ frm factory-zones | <pick the southern iron zone>
$ frm hypertube plan me cluster:acf8f80f
```

Reply:
> Planned: **13 entrances at 40°**, heading **200°** (SSW), 3326 m with a 156 m drop. Launch + landing pinged. FPS caveat: actual range can swing ±10%, so build a U-Jelly pad or wall at the landing. If you'd prefer a wiki-canonical build, `--snap-angle 45` rounds the launch to 45° (same entrance count).
