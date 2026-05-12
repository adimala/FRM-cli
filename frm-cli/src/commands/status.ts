import { get } from '../client.js';
import type { Config } from '../env.js';
import type { FrmPowerCircuit, FrmProdStat, FrmBuilding, FrmGenerator, FrmTrain, FrmPlayer } from '../frm-types.js';
import type { FrmStatusOut } from '../frm-types-out.js';

export async function status(cfg: Config): Promise<FrmStatusOut> {
  const [powerArr, prodArr, factoryArr, genArr, trainsArr, playersArr] = await Promise.all([
    get<FrmPowerCircuit[]>(cfg, '/getPower').catch(() => null),
    get<FrmProdStat[]>(cfg, '/getProdStats').catch(() => null),
    get<FrmBuilding[]>(cfg, '/getFactory').catch(() => null),
    get<FrmGenerator[]>(cfg, '/getGenerators').catch(() => null),
    get<FrmTrain[]>(cfg, '/getTrains').catch(() => null),
    get<FrmPlayer[]>(cfg, '/getPlayer').catch(() => null),
  ]);

  // Track which endpoints failed so callers can distinguish "empty" from "unavailable".
  const fetchErrors: string[] = [
    powerArr === null && 'getPower',
    prodArr === null && 'getProdStats',
    factoryArr === null && 'getFactory',
    genArr === null && 'getGenerators',
    trainsArr === null && 'getTrains',
    playersArr === null && 'getPlayer',
  ].filter((x): x is string => typeof x === 'string');

  const circuits = (powerArr ?? []).map((c) => ({
    circuit: c.CircuitGroupID,
    production: c.PowerProduction,
    consumed: c.PowerConsumed,
    capacity: c.PowerCapacity,
    maxConsumed: c.PowerMaxConsumed,
    batteryPercent: c.BatteryPercent,
    batteryCapacity: c.BatteryCapacity,
    headroomMW: (c.PowerCapacity ?? 0) - (c.PowerConsumed ?? 0),
    fuseRisk: (c.PowerCapacity ?? 0) > 0 && (c.PowerMaxConsumed ?? 0) > (c.PowerCapacity ?? 0),
  }));
  const totalProd = circuits.reduce((s, c) => s + (c.production ?? 0), 0);
  const totalCons = circuits.reduce((s, c) => s + (c.consumed ?? 0), 0);
  const totalCap = circuits.reduce((s, c) => s + (c.capacity ?? 0), 0);

  const starved = (prodArr ?? [])
    .filter((r) => r.MaxConsumed > 0 && r.ConsPercent < 90)
    .map((r) => ({ name: r.Name, consPercent: r.ConsPercent, currentConsumed: r.CurrentConsumed, maxConsumed: r.MaxConsumed }))
    .sort((a, b) => a.consPercent - b.consPercent)
    .slice(0, 10);

  const idleMachines = (factoryArr ?? []).filter((b) => b.IsConfigured && (!b.IsProducing || (b.Productivity ?? 0) === 0));
  const idleByRecipe: Record<string, number> = {};
  for (const b of idleMachines) {
    const k = b.Recipe ?? '(unconfigured)';
    idleByRecipe[k] = (idleByRecipe[k] ?? 0) + 1;
  }

  const idleGenerators = (genArr ?? []).filter((g) => (g.LoadPercentage ?? 0) === 0).length;
  const fuseTripped = (factoryArr ?? []).filter((b) => b.PowerInfo?.FuseTriggered).length
    + (genArr ?? []).filter((g) => g.PowerInfo?.FuseTriggered).length;

  const onlinePlayers = (playersArr ?? []).filter((p) => p.Online).map((p) => ({ name: p.Name, hp: p.PlayerHP, location: p.location }));
  const trainSummary = (trainsArr ?? []).map((t) => ({
    name: t.Name,
    status: t.Status,
    selfDriving: t.SelfDriving,
    derailed: t.Derailed || t.PendingDerail,
    station: t.TrainStation,
    payloadMass: t.PayloadMass,
    maxPayloadMass: t.MaxPayloadMass,
  }));
  const derailedTrains = trainSummary.filter((t) => t.derailed).length;

  const alerts: string[] = [];
  if (fetchErrors.length > 0) alerts.push(`fetch errors: ${fetchErrors.join(', ')} — data may be incomplete`);
  if (totalCons > totalCap) alerts.push(`brownout: total consumption ${totalCons.toFixed(1)} MW exceeds capacity ${totalCap.toFixed(1)} MW`);
  if (circuits.some((c) => c.fuseRisk)) alerts.push(`fuse risk: max-consumed exceeds capacity on ${circuits.filter((c) => c.fuseRisk).length} circuit(s)`);
  if (fuseTripped > 0) alerts.push(`${fuseTripped} machine(s) with fuse tripped`);
  if (derailedTrains > 0) alerts.push(`${derailedTrains} train(s) derailed or pending derail`);
  for (const g of genArr ?? []) {
    if (g.NuclearWarning && g.NuclearWarning !== '' && g.NuclearWarning.toLowerCase() !== 'none') alerts.push(`nuclear: ${g.Name} ${g.ID}: ${g.NuclearWarning}`);
  }

  return {
    timestamp: new Date().toISOString(),
    ...(fetchErrors.length > 0 ? { fetchErrors } : {}),
    power: {
      totalProductionMW: totalProd,
      totalConsumedMW: totalCons,
      totalCapacityMW: totalCap,
      headroomMW: totalCap - totalCons,
      circuits,
    },
    production: {
      itemsTracked: prodArr?.length ?? 0,
      starvedTop10: starved,
    },
    machines: {
      total: factoryArr?.length ?? 0,
      idle: idleMachines.length,
      idleByRecipe,
    },
    generators: {
      total: genArr?.length ?? 0,
      idle: idleGenerators,
    },
    trains: {
      total: trainsArr?.length ?? 0,
      derailed: derailedTrains,
      list: trainSummary,
    },
    players: {
      total: playersArr?.length ?? 0,
      online: onlinePlayers.length,
      onlineList: onlinePlayers,
    },
    alerts,
  };
}
