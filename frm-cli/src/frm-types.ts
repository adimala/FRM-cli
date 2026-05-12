// Raw FRM API response shapes (PascalCase, as returned by the server).
// Fields are typed from the existing mappers; use `?` for fields that vary across builds.
// These are "input" types — only cover what the CLI actually reads.

export interface FrmLocation {
  x: number;
  y: number;
  z: number;
}

export interface FrmPowerInfo {
  PowerConsumed?: number;
  FuseTriggered?: boolean;
}

// /getPower
export interface FrmPowerCircuit {
  CircuitGroupID: number;
  PowerProduction: number;
  PowerConsumed: number;
  PowerCapacity: number;
  PowerMaxConsumed: number;
  BatteryPercent?: number;
  BatteryCapacity?: number;
  FuseTriggered?: boolean;
}

// /getProdStats
export interface FrmProdStat {
  Name: string;
  ClassName: string;
  Type?: string;
  ProdPerMin: number;
  ProdPercent: number;
  ConsPercent: number;
  CurrentProd: number;
  MaxProd: number;
  CurrentConsumed: number;
  MaxConsumed: number;
}

// /getFactory (also used by per-type endpoints: getAssembler, getSmelter, etc.)
export interface FrmBuilding {
  ID: string;
  Name: string;
  ClassName: string;
  Recipe: string;
  RecipeClassName: string;
  IsProducing: boolean;
  IsPaused: boolean;
  IsConfigured: boolean;
  Productivity: number;
  ManuSpeed: number;
  PowerShards: number;
  Somersloops: number;
  PowerInfo?: FrmPowerInfo;
  location: FrmLocation;
  BoundingBox?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
  production: FrmBuildingFlowItem[];
  ingredients: FrmBuildingFlowItem[];
  InputInventory: FrmInventorySlot[];
  OutputInventory: FrmInventorySlot[];
}

export interface FrmBuildingFlowItem {
  Name: string;
  ClassName?: string;
  MaxProd?: number;
  CurrentProd?: number;
  MaxConsumed?: number;
  CurrentConsumed?: number;
  ConsPercent?: number;
  Amount?: number;
  MaxAmount?: number;
}

export interface FrmInventorySlot {
  Name?: string;
  ClassName?: string;
  Amount?: number;
  MaxAmount?: number;
}

// /getGenerators
export interface FrmGenerator {
  ID: string;
  Name: string;
  ClassName: string;
  FuelResource?: string;
  LoadPercentage: number;
  IsFullSpeed?: boolean;
  CanStart?: boolean;
  PowerProductionPotential?: number;
  ProductionCapacity?: number;
  CurrentPotential?: number;
  FuelAmount?: number;
  FuelInventory?: FrmInventorySlot[];
  Supplement?: unknown;
  WasteInventory?: FrmInventorySlot[];
  NuclearWarning?: string;
  PowerInfo?: FrmPowerInfo;
  location: FrmLocation;
}

// /getTrains
export interface FrmTrain {
  ID: string;
  Name: string;
  Status: string;
  Derailed: boolean;
  PendingDerail: boolean;
  SelfDriving: string;
  Docking?: string;
  Path: string;
  ForwardSpeed: number;
  ThrottlePercent: number;
  TrainStation: string;
  TimeTable?: Array<{ StationName: string }>;
  TimeTableIndex?: number;
  PayloadMass?: number;
  MaxPayloadMass?: number;
  location: FrmLocation;
}

// /getTrainSignals
export interface FrmSignal {
  ID: string;
  Name: string;
  ClassName?: string;
  Aspect: string;
  BlockValid: string;
  location: FrmLocation;
}

// /getPlayer
export interface FrmPlayer {
  Name: string;
  PlayerName?: string;
  Online: boolean | string | number;
  PlayerHP?: number;
  location?: FrmLocation;
}

// /getStorageInv
export interface FrmStorageContainer {
  ID?: string;
  Name?: string;
  ClassName?: string;
  location?: FrmLocation;
  Inventory: FrmInventorySlot[];
}

// /getSplitterMerger
export interface FrmSplitterMerger {
  Name: string;
  ClassName: string;
  location: FrmLocation;
  Splitter?: { Left: string[]; Center: string[]; Right: string[] };
  PriorityMerger?: { Left: number; Center: number; Right: number };
}

// /getThroughputCounter
export interface FrmThroughputCounter {
  Name: string;
  ClassName: string;
  Belt?: { Name?: string; ClassName?: string; ItemsPerMinute?: number };
  CalculatedAverage?: number;
  Confidence?: number;
  location: FrmLocation;
}

// /getArtifacts (Mercer Spheres, Somersloops)
export interface FrmArtifact {
  ID: string;
  Name: string;
  ClassName: string;
  location: FrmLocation;
}

// /getPowerSlug
export interface FrmPowerSlug {
  ID: string;
  Name: string;
  ClassName: string;
  location: FrmLocation;
}

// /getResearchTrees
export interface FrmResearchNode {
  ID: string;
  Name: string;
  Category?: string;
  State: string;
  TechTier?: number;
  TimeToComplete?: number;
  Cost?: Array<{ Name: string; ClassName: string; Amount: number; MaxAmount: number }>;
}

export interface FrmResearchTree {
  Name: string;
  Nodes: FrmResearchNode[];
}

// /getLifts
export interface FrmLift {
  ID: string;
  Name: string;
  ClassName: string;
  location0: FrmLocation;
  Connected0: boolean | string;
  location1: FrmLocation;
  Connected1: boolean | string;
  Length: number;        // cm
  ItemsPerMinute: number;
}

// /getMapMarkers
export interface FrmMapMarker {
  Name?: string;
  ClassName?: string;
  Color?: string;
  location?: FrmLocation;
}

// /getRecipes — minimal; full shape consumed by recipeDb.ts
export interface FrmRecipeItem {
  Name: string;
  ClassName: string;
  Amount: number;
}

// /getResourceSink
export interface FrmResourceSink {
  Name: string;
  ClassName: string;
  CouponType: { Name: string; ClassName: string };
  NumCoupon: number;
  Percent: number;
  GraphPoints: number[];
  TotalPoints: number;
  PointsToCoupon: number;
}

export interface FrmRecipe {
  Name: string;
  ClassName: string;
  Ingredients: FrmRecipeItem[];
  Products: FrmRecipeItem[];
  ProducedIn?: string[];
  ManufacturingDuration?: number;
  ManufacturingMenuPriority?: number;
  IsAlternate?: boolean;
}
