import { get } from '../client.js';
import type { Config } from '../env.js';

// `frm trains-health` — composite report. Identifies trains in a problem state
// (derailed, pending-derail, idle, path-error, self-driving error) and correlates
// each with nearby signals so the AI can pinpoint a likely cause without a graph walk.

interface TrainRow {
  ID: string;
  Name: string;
  Status: string;
  Derailed: boolean;
  PendingDerail: boolean;
  SelfDriving: string;
  Docking: string;
  Path: string;
  ForwardSpeed: number;
  ThrottlePercent: number;
  TrainStation: string;
  TimeTable?: { StationName: string }[];
  TimeTableIndex?: number;
  location: { x: number; y: number; z: number };
}

interface SignalRow {
  ID: string;
  Name: string;
  Aspect: string;
  BlockValid: string;
  location: { x: number; y: number; z: number };
}

const NEAR_SIGNAL_RADIUS_CM = 50_000; // 500 m

function distance2D(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function trainIssues(t: TrainRow): string[] {
  const issues: string[] = [];
  if (t.Derailed) issues.push('derailed');
  if (t.PendingDerail) issues.push('pending-derail');
  if (t.SelfDriving && t.SelfDriving !== 'SDLE_NoError') issues.push(`self-driving:${t.SelfDriving}`);
  if (t.Path && t.Path !== 'PDE_NoError') issues.push(`path:${t.Path}`);
  if (t.Status === 'Idle' && Math.abs(Number(t.ForwardSpeed ?? 0)) < 0.1) issues.push('idle');
  return issues;
}

export async function trainsHealth(cfg: Config) {
  const [trainsData, signalsData] = await Promise.all([
    get(cfg, '/getTrains') as Promise<TrainRow[]>,
    get(cfg, '/getTrainSignals').catch(() => [] as SignalRow[]) as Promise<SignalRow[]>,
  ]);

  const trains = (Array.isArray(trainsData) ? trainsData : []).map((t) => ({
    id: t.ID,
    name: t.Name,
    status: t.Status,
    derailed: t.Derailed,
    pendingDerail: t.PendingDerail,
    selfDriving: t.SelfDriving,
    docking: t.Docking,
    path: t.Path,
    forwardSpeed: +Number(t.ForwardSpeed ?? 0).toFixed(2),
    throttlePercent: +Number(t.ThrottlePercent ?? 0).toFixed(1),
    station: t.TrainStation,
    timetableNext: t.TimeTable && t.TimeTableIndex != null ? t.TimeTable[t.TimeTableIndex]?.StationName : undefined,
    location: t.location,
    issues: trainIssues(t),
  }));

  const signals = (Array.isArray(signalsData) ? signalsData : []).map((s) => ({
    id: s.ID,
    name: s.Name,
    aspect: s.Aspect,
    blockValid: s.BlockValid,
    location: s.location,
  }));

  const problemTrains = trains.filter((t) => t.issues.length > 0);
  const problemTrainsWithSignals = problemTrains.map((t) => {
    const ranked = signals
      .map((s) => ({ signal: s, dist: distance2D(t.location, s.location) }))
      .filter((r) => r.dist < NEAR_SIGNAL_RADIUS_CM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 3)
      .map((r) => ({ ...r.signal, distanceCm: Math.round(r.dist) }));
    return { ...t, nearestSignals: ranked };
  });

  const blockedSignals = signals.filter(
    (s) => s.aspect && s.aspect !== 'RBV_Proceed' && s.aspect !== 'RBV_Clear'
  );
  const invalidBlocks = signals.filter((s) => s.blockValid && s.blockValid !== 'RBV_Valid');

  return {
    summary: {
      totalTrains: trains.length,
      problemTrains: problemTrains.length,
      derailedOrPending: trains.filter((t) => t.derailed || t.pendingDerail).length,
      idle: trains.filter((t) => t.issues.includes('idle')).length,
      pathErrors: trains.filter((t) => t.issues.some((i) => i.startsWith('path:'))).length,
      totalSignals: signals.length,
      nonProceedAspects: blockedSignals.length,
      invalidBlocks: invalidBlocks.length,
    },
    problemTrains: problemTrainsWithSignals,
    invalidBlocks: invalidBlocks.slice(0, 10),
  };
}
