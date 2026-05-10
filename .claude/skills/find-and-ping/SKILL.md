---
name: find-and-ping
description: Locate something in the running Satisfactory game and drop a world ping at its coordinates so the player can navigate to it. Use when the user asks "where is X", "show me Y", "ping Z", "find the nearest…", "ping the nearest hard drive / crash site / drop pod / resource node / idle machine / derailed train / player". Resolves buildings, players, idle machines, resource nodes, trains, storage-by-item, drop pods (crash sites / hard drives), artifacts (Mercer Spheres, Somersloops), and crates via FRM, then calls `frm ping <x> <y> <z>`.
model: inherit
effort: low
---

# find-and-ping

Locate something in-world, then drop a ping at the coordinates.

## What you can find

| Target | FRM command | Filter on |
|---|---|---|
| **Crash site / hard drive / drop pod** | `frm get getDropPod` | `Looted == false` (every unlooted pod has a hard drive) |
| **Mercer Sphere / Somersloop / artifact** | `frm get getArtifacts` | `Name`, plus check `getCrateInv` for picked-up ones |
| **Crate (death/dismantle)** | `frm get getCrateInv` | `Type`, `Inventory[].Name` |
| Idle machine running recipe X | `frm factory --idle --recipe X` | `recipe`, `name` |
| Specific building class | `frm factory --class Manufacturer` | `className` |
| Idle generator | `frm generators --idle` | `name`, `className` |
| Player by name | `frm players` | `Name` |
| Train by name / derailed | `frm trains` | `Name`, `Derailed`, `PendingDerail` |
| Container holding item X | `frm storage --item X` | `Inventory[].Name` |
| Unexploited resource node | `frm resources` | `Exploited == false`, `Name`, `Purity` |
| Anything else | `frm get <endpoint>` | manual |

**Crash site / hard drive note:** in Satisfactory 1.0+, every unlooted crash site contains a hard drive. Filter `getDropPod` on `Looted == false`. The `RequiredItem` field is the unlock cost (an item the player must bring), not the contents. If `RequiredItem.Name != "N/A"`, mention it in the reply so the player knows what to grab.

## Workflow

1. **Disambiguate the ask if genuinely ambiguous.** "Where's my screw factory" can mean an assembler on Screws, a constructor on Screws, or storage holding screws. Ask one short clarifying question only when the data can't disambiguate.

2. **Query FRM** with the most specific filter. Examples:
   - "Nearest hard drive / crash site": `frm get getDropPod` → filter `Looted == false` → pipe to `frm coord nearest --from me --top 1`. The `node -e` filter pattern: `frm get getDropPod | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const a=JSON.parse(d);process.stdout.write(JSON.stringify(a.filter(p=>!p.Looted)));});" | frm coord nearest --from me --top 1`
   - "Find my idle assemblers running Copper Rotor" → `frm factory --idle --recipe "Copper Rotor"`
   - "Where's the derailed train" → `frm trains` then filter `Derailed || PendingDerail`
   - "Closest pure iron node" → `frm resources | frm coord nearest --from me --top 1` after filtering `Name: "Iron Ore", Purity: "Pure", Exploited: false`

3. **Extract coordinates.** All FRM responses include `location.{x,y,z}` (UE centimeters). Coordinates may also be inside `features.geometry.coordinates`.

4. **Drop the ping.**
   ```
   frm ping <x> <y> <z>
   ```

5. **Tell the user** with one line: target, coordinates, and the field that matched. "Pinged Train *Main to Plains* at `(114400, 17896, 26547)` — `PendingDerail: true`."

## Multiple matches

- For "nearest X to me": pipe the FRM read into `frm coord nearest --from me --top N`. Don't roll your own distance math — use the tool. Example: `frm resources | frm coord nearest --from me --top 5`.
- For "ping all of them": loop `frm ping` over every match.
- For ambiguous-quantity asks ("where's my idle assembler"): ping the first match by default and tell the user how many others exist; let them ask for the rest.

## Naming the location

Pings show as a coordinate on the map; people navigate better with a nearby landmark name. After resolving the target's coords, run:
```
frm coord nearest-landmark <x> <y> --top 1
```
to get the closest train station / drone station / Hub / space elevator. Include it in your reply: "Pinged at `(157587, 200942, -2261)` — near drone station `TURBOMOTORS_TANK_IN`."

## Don'ts

- Don't ping if the target's coordinates are `{x: 0, y: 0, z: 0}` — that's an unset/missing actor, not a real location.
- Don't ping for informational questions ("how many assemblers do I have?") — that's a count, not a location.

## Example

User: "Where's the train that's derailed?"

```
$ frm trains
[ ...3 trains, one with "PendingDerail": true at (114400, 17896, 26547)... ]
$ frm ping 114400 17896 26547
```

Reply:
> Pinged train **Main to Plains** at `(114400, 17896, 26547)` — `PendingDerail: true`.
