---
description: Audit a Satisfactory save file and report on factory health, power, and idle machines
---

Perform a factory audit using the save parser CLI. The save file path may be passed as $ARGUMENTS, or ask the user for it if not provided.

## Workflow

1. **Get the save file path.**
   - If $ARGUMENTS is set, use it as the local path.
   - If the file needs to be downloaded from the dedicated server first, tell the user SFTP integration is not yet set up and ask them to copy the file locally.

2. **Run the full audit:**
   ```bash
   ./sav audit <path/to/file.sav>
   ```
   This returns JSON with: session info, play time, machine counts by type, idle count, generator breakdown, estimated generation and consumption MW, and flags.

3. **If you need to drill into specific machines**, use:
   ```bash
   # All machines of a type (partial class name match):
   ./sav find <file.sav> --class Assembler

   # Machines running a specific recipe (partial match):
   ./sav find <file.sav> --recipe Motor

   # Combined filter:
   ./sav find <file.sav> --class Manufacturer --recipe Computer --limit 20
   ```

4. **For power-only breakdown:**
   ```bash
   ./sav power <file.sav>
   ```

5. **For lightweight summary only:**
   ```bash
   ./sav summarize <file.sav>
   ```

## How to interpret the output

- `productionMachines.idle` — machines with no recipe set; these are wasted floor space or await wiring.
- `flags.idlePercent` — idle machines as % of total. Above 15% warrants a call-out.
- `flags.powerSurplusMW` — estimated generation minus estimated consumption. Negative = risk of brownout. These are estimates at 100% base clock; actual values differ with overclocking and geothermal purity.
- `flags.highIdleCount` — true when idle > 10 machines.
- `power.generators` — sorted by total MW; shows which fuel type dominates.
- `productionMachines.byType` — tells you the factory's production profile (e.g. heavy on Assemblers = mid-tier, Manufacturers = late-tier).

## Output to user

Write a concise markdown report covering:
1. **Session snapshot** — play time, save version, total object count
2. **Production overview** — machine type breakdown, idle count and %, top recipes if drilled in
3. **Power situation** — generation vs consumption estimate, surplus/deficit, dominant generator type
4. **Flags & recommendations** — idle machines to wire up, power headroom, next steps based on machine profile

Keep the report under 400 words unless the user asks for detail. Offer to drill into idle machines or specific recipes on request.
