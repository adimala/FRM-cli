import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { get } from '../client.js';
import type { Config } from '../env.js';
import { readCache } from './factoryMap.js';

// ── schema version ────────────────────────────────────────────────────────────
// Bump when Snapshot shape changes in a breaking way — loadSnapshot returns null on mismatch.

const SNAPSHOT_SCHEMA = 1;

// ── snapshot types ─────────────────────────────────────────────────────────────
// Each category is a standalone interface. Adding a category = add interface + capture fn +
// diff fn + field to Snapshot + field to SessionDiff + entry in buildPrompt.

export interface Snapshot {
  schemaVersion: number;
  playerName: string;
  capturedAt: string;
  onlinePlayers: string[];
  schematics: { completedNames: string[] };
  hardDrives: { lootedIds: string[] };
  elevator: { phases: string[] };
  factoryZones: { zones: { id: string; label: string; dominantOutput?: string }[] };
  trainStations: { names: string[] };
}

// ── diff result ────────────────────────────────────────────────────────────────

export interface SessionDiff {
  durationAway: string;
  schematicsCompleted: string[];
  hardDrivesLooted: number;
  elevatorDeliveries: string[];
  newFactoryZones: { label: string; dominantOutput?: string }[];
  newStations: string[];
  powerStrain: { circuitId: number; consumed: number; capacity: number } | null;
  otherPlayersActive: string[];
}

// ── per-category capture functions ─────────────────────────────────────────────
// Each returns a safe default on error so a flaky endpoint never blocks the snapshot.

async function captureSchematics(cfg: Config): Promise<Snapshot['schematics']> {
  try {
    const data = (await get(cfg, '/getSchematics')) as any[];
    const completedNames = (Array.isArray(data) ? data : [])
      .filter((s: any) => s.bIsCompleted === true || s.bIsCompleted === 'true')
      .map((s: any) => String(s.Name ?? s.SchematicName ?? s.ClassName ?? ''))
      .filter(Boolean);
    return { completedNames };
  } catch {
    return { completedNames: [] };
  }
}

async function captureHardDrives(cfg: Config): Promise<Snapshot['hardDrives']> {
  try {
    const data = (await get(cfg, '/getDropPod')) as any[];
    const lootedIds = (Array.isArray(data) ? data : [])
      .filter((p: any) => p.Looted === true || p.Looted === 'true')
      .map((p: any) =>
        String(p.ID ?? p.PodName ?? JSON.stringify({ x: p.Location?.x ?? p.x, y: p.Location?.y ?? p.y }))
      );
    return { lootedIds };
  } catch {
    return { lootedIds: [] };
  }
}

async function captureElevator(cfg: Config): Promise<Snapshot['elevator']> {
  try {
    const data = (await get(cfg, '/getSpaceElevator')) as any;
    const items = Array.isArray(data) ? data : data ? [data] : [];
    const phases: string[] = [];
    for (const item of items) {
      const phase = item.Phase ?? item.CurrentPhase ?? item.CompletedPhase ?? item.PhaseProgress;
      if (phase != null) phases.push(String(phase));
    }
    return { phases };
  } catch {
    return { phases: [] };
  }
}

function captureFactoryZones(): Snapshot['factoryZones'] {
  const map = readCache();
  if (!map) return { zones: [] };
  return {
    zones: map.clusters.map((c) => ({
      id: c.id,
      label: c.label,
      dominantOutput: c.recipeFlow.outputs[0]?.item,
    })),
  };
}

async function captureTrainStations(cfg: Config): Promise<Snapshot['trainStations']> {
  try {
    const data = (await get(cfg, '/getTrainStation')) as any[];
    const names = (Array.isArray(data) ? data : [])
      .map((s: any) => String(s.Name ?? s.StationName ?? s.ID ?? ''))
      .filter(Boolean);
    return { names };
  } catch {
    return { names: [] };
  }
}

async function captureOnlinePlayers(cfg: Config): Promise<string[]> {
  try {
    const data = (await get(cfg, '/getPlayer')) as any[];
    return (Array.isArray(data) ? data : [])
      .filter((p: any) => p.Online === true || p.Online === 'true' || p.Online === 1)
      .map((p: any) => String(p.Name ?? p.PlayerName ?? ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ── main capture ───────────────────────────────────────────────────────────────

export async function captureSnapshot(cfg: Config, playerName: string): Promise<Snapshot> {
  const [schematics, hardDrives, elevator, trainStations, onlinePlayers] = await Promise.all([
    captureSchematics(cfg),
    captureHardDrives(cfg),
    captureElevator(cfg),
    captureTrainStations(cfg),
    captureOnlinePlayers(cfg),
  ]);

  const snapshot: Snapshot = {
    schemaVersion: SNAPSHOT_SCHEMA,
    playerName,
    capturedAt: new Date().toISOString(),
    onlinePlayers,
    schematics,
    hardDrives,
    elevator,
    factoryZones: captureFactoryZones(),
    trainStations,
  };

  _writeSnapshot(snapshot);
  return snapshot;
}

// ── snapshot persistence ───────────────────────────────────────────────────────

function sessionPath(playerName: string): string {
  const safe = playerName.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return resolve(process.cwd(), '.frm-cache', 'sessions', `${safe}.json`);
}

function _writeSnapshot(snapshot: Snapshot): void {
  const dir = resolve(process.cwd(), '.frm-cache', 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(sessionPath(snapshot.playerName), JSON.stringify(snapshot, null, 2));
}

export function loadSnapshot(playerName: string): Snapshot | null {
  const path = sessionPath(playerName);
  if (!existsSync(path)) return null;
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
    if (data.schemaVersion !== SNAPSHOT_SCHEMA) return null;
    return data;
  } catch {
    return null;
  }
}

// ── per-category diff functions ────────────────────────────────────────────────

function diffSchematics(prev: Snapshot['schematics'], curr: Snapshot['schematics']): string[] {
  const prevSet = new Set(prev.completedNames);
  return curr.completedNames.filter((n) => !prevSet.has(n));
}

function diffHardDrives(prev: Snapshot['hardDrives'], curr: Snapshot['hardDrives']): number {
  const prevSet = new Set(prev.lootedIds);
  return curr.lootedIds.filter((id) => !prevSet.has(id)).length;
}

function diffElevator(prev: Snapshot['elevator'], curr: Snapshot['elevator']): string[] {
  const prevSet = new Set(prev.phases);
  return curr.phases.filter((p) => !prevSet.has(p));
}

function diffFactoryZones(
  prev: Snapshot['factoryZones'],
  curr: Snapshot['factoryZones'],
): SessionDiff['newFactoryZones'] {
  const prevIds = new Set(prev.zones.map((z) => z.id));
  return curr.zones
    .filter((z) => !prevIds.has(z.id))
    .map(({ label, dominantOutput }) => ({ label, dominantOutput }));
}

function diffStations(prev: Snapshot['trainStations'], curr: Snapshot['trainStations']): string[] {
  const prevSet = new Set(prev.names);
  return curr.names.filter((n) => !prevSet.has(n));
}

async function checkPowerStrain(cfg: Config): Promise<SessionDiff['powerStrain']> {
  try {
    const data = (await get(cfg, '/getPower')) as any[];
    if (!Array.isArray(data)) return null;
    for (const circuit of data) {
      const consumed = Number(circuit.PowerConsumed ?? 0);
      const capacity = Number(circuit.PowerCapacity ?? 0);
      if (capacity > 0 && consumed >= capacity) {
        return { circuitId: Number(circuit.CircuitGroupID ?? circuit.ID ?? 0), consumed, capacity };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// ── compute diff ───────────────────────────────────────────────────────────────

export async function computeDiff(cfg: Config, prev: Snapshot, curr: Snapshot): Promise<SessionDiff> {
  const durationMs = new Date(curr.capturedAt).getTime() - new Date(prev.capturedAt).getTime();

  const otherPlayersActive = [
    ...new Set(
      [...prev.onlinePlayers, ...curr.onlinePlayers].filter((n) => n !== curr.playerName)
    ),
  ];

  const powerStrain = await checkPowerStrain(cfg);

  return {
    durationAway: formatDuration(Math.max(0, durationMs)),
    schematicsCompleted: diffSchematics(prev.schematics, curr.schematics),
    hardDrivesLooted: diffHardDrives(prev.hardDrives, curr.hardDrives),
    elevatorDeliveries: diffElevator(prev.elevator, curr.elevator),
    newFactoryZones: diffFactoryZones(prev.factoryZones, curr.factoryZones),
    newStations: diffStations(prev.trainStations, curr.trainStations),
    powerStrain,
    otherPlayersActive,
  };
}

// ── prompt builder ─────────────────────────────────────────────────────────────

function isDiffEmpty(diff: SessionDiff): boolean {
  return (
    diff.schematicsCompleted.length === 0 &&
    diff.hardDrivesLooted === 0 &&
    diff.elevatorDeliveries.length === 0 &&
    diff.newFactoryZones.length === 0 &&
    diff.newStations.length === 0 &&
    diff.powerStrain === null &&
    diff.otherPlayersActive.length === 0
  );
}

// ── baseline all players ───────────────────────────────────────────────────────

export async function baselineAllPlayers(
  cfg: Config,
): Promise<{ player: string; path: string }[]> {
  const data = (await get(cfg, '/getPlayer')) as any[];
  const players = (Array.isArray(data) ? data : [])
    .map((p: any) => String(p.Name ?? p.PlayerName ?? ''))
    .filter(Boolean);

  const results: { player: string; path: string }[] = [];
  for (const name of players) {
    await captureSnapshot(cfg, name);
    const safe = name.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    results.push({
      player: name,
      path: resolve(process.cwd(), '.frm-cache', 'sessions', `${safe}.json`),
    });
  }
  return results;
}

export function buildPrompt(playerName: string, diff: SessionDiff): string | null {
  if (isDiffEmpty(diff)) return null;

  return `Player "${playerName}" just logged back into Satisfactory after being away for ${diff.durationAway}. \
Post one or more in-game chat messages summarizing what changed while they were gone. \
Each message must be prefixed with "@${playerName}:". \
Each message should be short — 1–3 sentences or a simple list; full sentences are not required. \
Group related items into the same message. Skip any field that is empty, zero, or null. \
Use casual, friendly tone. Run \`frm chat "<msg>"\` once for each message you want to send.

Field meanings — only include a message for a field if it has real content:
- durationAway: How long they were offline. Always lead with this if notable (over 30 minutes).
- schematicsCompleted: Research/schematics unlocked while away. List the names. These are big milestones.
- hardDrivesLooted: Hard drives (crash sites) collected. State as "N hard drive(s) collected".
- elevatorDeliveries: Space elevator phase deliveries or milestones completed. Highlight prominently — major progress gates.
- newFactoryZones: New factory clusters that appeared. Use the label and dominantOutput if present.
- newStations: New train stations added. List by name.
- powerStrain: Only present if a power circuit is at or over capacity right now. Phrase as a warning to check power.
- otherPlayersActive: Players who were online during the absence. Mention briefly so they know who was working.

Diff:
${JSON.stringify(diff, null, 2)}`;
}
