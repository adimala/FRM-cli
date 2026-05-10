# FRM API Reference (Official Docs Snapshot)

Saved from https://docs.ficsit.app/ficsitremotemonitoring/latest/json/json.html  
Source: https://github.com/porisius/FicsitRemoteMonitoring — `docs/modules/ROOT/pages/json/_read.adoc` and `_write.adoc`  
Date saved: 2026-05-09

---

## Read Endpoints

| Resource | Endpoint | Description |
|---|---|---|
| Chat | getChatMessages | Gets a list of recent chat messages. |
| Factory | getAssembler | Gets a list of all assemblers. |
| Factory | getBlender | Gets a list of all blenders. |
| Factory | getConstructor | Gets a list of all constructors. |
| Factory | getConverter | Gets a list of all converters. |
| Factory | getElevators | Gets a list of all elevators. |
| Factory | getEncoder | Gets a list of all encoders. |
| Factory | getFactory | Gets a list of all factories (smelters, constructors, assemblers, foundries, etc.). |
| Factory | getSmelter | Gets a list of all smelters. |
| Factory | getRefinery | Gets a list of all refineries. |
| Factory | getManufacturer | Gets a list of all manufacturers. |
| Factory | getPackager | Gets a list of all packagers. |
| Factory | getParticle | Gets a list of all particle accelerators. |
| Factory | getFoundry | Gets a list of all foundries. |
| Factory | getBelts | Gets a list of all conveyor belts. |
| Factory | getCables | Gets a list of all power cables. |
| Factory | getHypertube | Gets a list of all hypertube pipes. |
| Factory | getPipeJunctions | Gets a list of all pipe junctions. |
| Factory | getPipes | Gets a list of all pipelines. |
| Factory | getPump | Gets a list of all pipeline pumps. |
| Factory | getTrainRails | Gets a list of all railways. |
| Factory | getExtractor | Gets a list of all miners. |
| Factory | getFrackingActivator | Gets a list of all fracking activators. |
| Factory | getPortal | Gets a list of all portals. |
| Factory | getRadarTower | Gets a list of all radar towers. |
| Factory | getResourceSinkBuilding | Gets a list of all resource sinks. |
| Factory | getSpaceElevator | Gets a list of all space elevators. |
| Factory | getHUBTerminal | Gets a list of the HUB Terminals. |
| Factory | getSwitches | Gets a list of all switches (priority power switches and power switches). |
| Generators | getGenerators | Gets a list of all generators (biomass burners, coal generators, etc.). |
| Generators | getBiomassGenerator | Gets a list of all biomass generators. |
| Generators | getCoalGenerator | Gets a list of all coal generators. |
| Generators | getNuclearGenerator | Gets a list of all nuclear generators. |
| Generators | getFuelGenerator | Gets a list of all fuel generators. |
| Generators | getGeothermalGenerator | Gets a list of all geothermal generators. |
| Inventory | getCloudInv | Gets a list of the cloud inventory. |
| Inventory | getWorldInv | Gets a list of the world inventory. |
| Inventory | getStorageInv | Gets a list of all storage inventories. |
| Resource Nodes | getResourceNode | Gets a list of all resource ore nodes. |
| Resource Nodes | getResourceGeyser | Gets a list of all geysers. |
| Resource Nodes | getResourceWell | Gets a list of all resource wells (fracking). |
| Session | getSessionInfo | Gets information about the current session. |
| Session | getResearchTrees | Gets a list of all MAM research trees. |
| Session | getPlayer | Gets a list of all players. |
| Session | getModList | Gets a list of all installed mods. |
| Sink | getSinkList | Gets a list of all sinkable items. |
| Sink | getResourceSink | Gets statistics about the resource sink (AWESOME Sink). |
| Sink | getExplorationSink | Gets statistics about the exploration sink. |
| Stations | getDroneStation | Gets a list of all drone stations. |
| Stations | getTrainStation | Gets a list of all train stations. |
| Stations | getTruckStation | Gets a list of all truck stations. |
| Vehicles | getDrone | Gets a list of all drones. |
| Vehicles | getExplorer | Gets a list of all explorers. |
| Vehicles | getFactoryCart | Gets a list of all factory carts. |
| Vehicles | getTractor | Gets a list of all tractors. |
| Vehicles | getTrains | Gets a list of all trains. |
| Vehicles | getTruck | Gets a list of all trucks. |
| Vehicles | getVehiclePaths | Gets a list of all vehicle paths. |
| Vehicles | getVehicles | Gets a list of all vehicles (tractors, trucks, trains, factory carts, etc.). |
| World | getCreatures | Gets a list of all creatures. |
| World | getDoggo | Gets a list of all tamed doggos. |
| World | getDropPod | Gets a list of all drop pods (crash sites). |
| World | getMapMarkers | Gets a list of all map markers. |
| World | getPowerSlug | Gets a list of all power slugs. |
| World | getProdStats | Gets production statistics. |
| World | getRecipes | Gets a list of all recipes. |
| World | getSchematics | Gets a list of all schematics. |
| World | getTapes | Gets information about song tapes. |
| World | getUnlockItems | Gets a list of unlockable actors (tapes, helmets, customizations). |
| World | getUObjectCount | Gets the current UObject count and capacity. |
| Power | getPower | Gets a list of all power circuits. |
| Power | getPowerUsage | Gets a list of buildings with power usage. |

---

## Write Endpoints

| Resource | Endpoint | Game Thread | Description |
|---|---|---|---|
| Chat | sendChatMessage | Yes | Sends a chat message to all players. |
| Factory | setEnabled | Yes | Updates the enabled/disabled status of a factory building. |
| Factory | setSwitches | Yes | Updates settings of a power switch (Name, Status, Priority). |
| World | createPing | Yes | Creates a world ping visible to all players. |
| World | setModSetting | Yes | Updates a mod setting. |
