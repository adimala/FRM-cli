# FRM Undocumented Endpoints

These 13 endpoints are registered on the live server but absent from the official docs at
https://docs.ficsit.app/ficsitremotemonitoring/latest/json/json.html as of 2026-05-09.
Field details sourced from the FRM source code on GitHub.

---

## Factory / Logistics

### `getLifts`
**Category:** Factory — Logistics  
Gets a list of all conveyor lifts (vertical conveyors). Uses the same underlying helper as `getBelts` but filtered to lift actors only.

| Field | Type | Description |
|---|---|---|
| SplineData | array | Spline point data describing the lift path |
| location0 | object | Start connection point (world position) |
| Connected0 | string | Connected component at start |
| location1 | object | End connection point (world position) |
| Connected1 | string | Connected component at end |
| Length | number | Length of the lift in cm |
| ItemsPerMinute | number | Belt speed rating in items/min |
| features | object | GeoJSON feature metadata |

---

### `getSplitterMerger`
**Category:** Factory — Logistics  
Gets a list of all splitters and mergers. Despite this description (and older docs) claiming only smart splitters and priority mergers are returned, live data confirms plain (dumb) splitters (`Build_ConveyorAttachmentSplitter_C`, 580 observed) and plain mergers (`Build_ConveyorAttachmentMerger_C`, 491 observed) ARE included. Smart splitters have a `Splitter` field; priority mergers have a `PriorityMerger` field; plain variants have neither.

| Field | Type | Description |
|---|---|---|
| Splitter | object | Present on smart splitters. Contains `Left`, `Center`, `Right` arrays of item class names for filter rules |
| PriorityMerger | object | Present on priority mergers. Contains `Center`, `Right`, `Left` with priority numbers |
| features | object | GeoJSON feature metadata |
| *(base buildable fields)* | | Name, ClassName, location, etc. |

---

### `getThroughputCounter`
**Category:** Factory — Logistics  
Gets a list of all conveyor belt monitors (throughput counters).

| Field | Type | Description |
|---|---|---|
| Belt | object | The monitored belt: `Name`, `ClassName`, `ItemsPerMinute` (belt speed rating) |
| CalculatedAverage | number | Measured average throughput in items/min |
| Confidence | number | Confidence level of the measurement (0–1) |
| TimePerAverageSection | number | Duration of each measurement window in seconds |
| MaxTotalAverageDuration | number | Maximum history duration used for averaging |
| features | object | GeoJSON feature metadata |

---

### `getHyperEntrance`
**Category:** Factory — Hypertubes  
Gets a list of all hypertube entrance buildings.

| Field | Type | Description |
|---|---|---|
| PowerInfo | object | Power consumption details |
| *(base buildable fields)* | | Name, ClassName, location, rotation, etc. |

---

### `getHyperJunctions`
**Category:** Factory — Hypertubes  
Gets a list of all hypertube junction buildings.

| Field | Type | Description |
|---|---|---|
| location0 | object | First connection point |
| location1 | object | Second connection point |
| *(base buildable fields)* | | Name, ClassName, location, rotation, etc. |

---

### `getTradingPost`
**Category:** Factory — Support  
Gets a list of all Trading Posts (the HUB building that hosts the AWESOME Shop). One per save.

| Field | Type | Description |
|---|---|---|
| HUBLevel | number | Current upgrade level of the HUB |
| features | object | GeoJSON feature metadata |
| *(base buildable fields)* | | Name, ClassName, location, rotation, etc. |

---

### `getBlueprints`
**Category:** Session  
Gets a list of all saved blueprints in the current save.

| Field | Type | Description |
|---|---|---|
| Name | string | Blueprint name |
| ClassName | string | Blueprint descriptor class name |
| Description | string | Blueprint description text |
| Dimensions | object | Blueprint size: `X`, `Y`, `Z` in meters |
| BlueprintCost | array | Items required to place the blueprint (inventory item format) |

---

## World / Resources

### `getArtifacts`
**Category:** World — Research  
Gets a list of all collectible artifacts in the world: Mercer Spheres and Somersloops.

| Field | Type | Description |
|---|---|---|
| Name | string | Display name of the artifact |
| ClassName | string | Actor class name |
| location | object | World position and rotation |
| features | object | GeoJSON feature metadata |

---

### `getResourceDeposit`
**Category:** World — Resources  
Gets a list of all resource deposits in the world (same schema as `getResourceNode` / `getResourceGeyser`).

| Field | Type | Description |
|---|---|---|
| ID | string | Actor name (unique identifier) |
| Name | string | Resource display name |
| ClassName | string | Resource class name |
| Purity | string | Human-readable purity: `"Impure"`, `"Normal"`, or `"Pure"` |
| EnumPurity | string | Raw enum string value |
| ResourceForm | string | `"Solid"`, `"Liquid"`, `"Gas"`, `"Heat"`, or `"Invalid"` |
| NodeType | string | Always `"Deposit"` for this endpoint |
| Exploited | boolean | Whether a miner is currently placed on this deposit |
| location | object | World position and rotation |
| features | object | GeoJSON feature metadata |

---

## World / Inventory

### `getCrateInv`
**Category:** World — Inventory  
Gets a list of all crates in the world (death crates from player deaths and dismantle crates from demolished buildings).

| Field | Type | Description |
|---|---|---|
| Type | string | Crate category: `"Death Crate"`, `"Dismantle Crate"`, `"None"`, or `"Unknown"` |
| Inventory | array | Items inside the crate (inventory item format) |
| features | object | GeoJSON feature metadata |
| *(base buildable fields)* | | Name, ClassName, location, rotation, etc. |

---

## World / Events

### `getItemPickups`
**Category:** World — Resources  
Gets a list of all item actors lying on the ground waiting to be picked up.

| Field | Type | Description |
|---|---|---|
| ClassName | string | Item actor class name |
| Item | object | Item descriptor and quantity |
| location | object | World position and rotation |
| features | object | GeoJSON feature metadata |

---

### `getFallingGiftBundles`
**Category:** World — Events (Seasonal)  
Gets a list of all falling gift bundles from seasonal events (e.g., FICSMAS). Only relevant when a seasonal event is active.

| Field | Type | Description |
|---|---|---|
| Name | string | Gift bundle display name |
| ClassName | string | Actor class name |
| location | object | World position and rotation |
| IsFalling | boolean | Whether the bundle is currently falling |
| HasLanded | boolean | Whether the bundle has landed |
| HasPickedUp | boolean | Whether the bundle has been collected |
| FallingSpeed | number | Current fall speed in m/s (raw value × 0.036) |

---

## Travel / Trains

### `getTrainSignals`
**Category:** Travel — Trains  
Gets a list of all railroad signals.

| Field | Type | Description |
|---|---|---|
| Aspect | string | Current signal state: `"Stop"`, `"Proceed"`, or similar |
| BlockValid | boolean | Whether the block ahead is valid/clear |
| features | object | GeoJSON feature metadata |
