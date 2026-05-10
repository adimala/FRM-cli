import { get } from '../client.js';
import type { Config } from '../env.js';

export async function status(cfg: Config) {
  const [powerArr, prodArr, factoryArr, genArr, trainsArr, playersArr] = (await Promise.all([
    get(cfg, '/getPower').catch(() => []),
    get(cfg, '/getProdStats').catch(() => []),
    get(cfg, '/getFactory').catch(() => []),
    get(cfg, '/getGenerators').catch(() => []),
    get(cfg, '/getTrains').catch(() => []),
    get(cfg, '/getPlayer').catch(() => []),
  ])) as any[][];

  const circuits = powerArr.map((c) => ({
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

  const starved = prodArr
    .filter((r) => r.MaxConsumed > 0 && r.ConsPercent < 90)
    .map((r) => ({ name: r.Name, consPercent: r.ConsPercent, currentConsumed: r.CurrentConsumed, maxConsumed: r.MaxConsumed }))
    .sort((a, b) => a.consPercent - b.consPercent)
    .slice(0, 10);

  const idleMachines = factoryArr.filter((b) => b.IsConfigured && (!b.IsProducing || (b.Productivity ?? 0) === 0));
  const idleByRecipe: Record<string, number> = {};
  for (const b of idleMachines) {
    const k = b.Recipe ?? '(unconfigured)';
    idleByRecipe[k] = (idleByRecipe[k] ?? 0) + 1;
  }

  const idleGenerators = genArr.filter((g) => (g.LoadPercentage ?? 0) === 0).length;
  const fuseTripped = factoryArr.filter((b) => b.PowerInfo?.FuseTriggered).length
    + genArr.filter((g) => g.PowerInfo?.FuseTriggered).length;

  const onlinePlayers = playersArr.filter((p) => p.Online).map((p) => ({ name: p.Name, hp: p.PlayerHP, location: p.location }));
  const trainSummary = trainsArr.map((t) => ({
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
  if (totalCons > totalCap) alerts.push(`brownout: total consumption ${totalCons.toFixed(1)} MW exceeds capacity ${totalCap.toFixed(1)} MW`);
  if (circuits.some((c) => c.fuseRisk)) alerts.push(`fuse risk: max-consumed exceeds capacity on ${circuits.filter((c) => c.fuseRisk).length} circuit(s)`);
  if (fuseTripped > 0) alerts.push(`${fuseTripped} machine(s) with fuse tripped`);
  if (derailedTrains > 0) alerts.push(`${derailedTrains} train(s) derailed or pending derail`);
  for (const g of genArr) {
    if (g.NuclearWarning && g.NuclearWarning !== '') alerts.push(`nuclear: ${g.Name} ${g.ID}: ${g.NuclearWarning}`);
  }

  return {
    timestamp: new Date().toISOString(),
    power: {
      totalProductionMW: totalProd,
      totalConsumedMW: totalCons,
      totalCapacityMW: totalCap,
      headroomMW: totalCap - totalCons,
      circuits,
    },
    production: {
      itemsTracked: prodArr.length,
      starvedTop10: starved,
    },
    machines: {
      total: factoryArr.length,
      idle: idleMachines.length,
      idleByRecipe,
    },
    generators: {
      total: genArr.length,
      idle: idleGenerators,
    },
    trains: {
      total: trainsArr.length,
      derailed: derailedTrains,
      list: trainSummary,
    },
    players: {
      total: playersArr.length,
      online: onlinePlayers.length,
      onlineList: onlinePlayers,
    },
    alerts,
  };
}
