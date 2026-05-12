import { get } from '../client.js';
import type { Config } from '../env.js';

const MFG_BUILDINGS = new Set([
  'Build_SmelterMk1_C',
  'Build_FoundryMk1_C',
  'Build_ConstructorMk1_C',
  'Build_AssemblerMk1_C',
  'Build_ManufacturerMk1_C',
  'Build_OilRefinery_C',
  'Build_Blender_C',
  'Build_Packager_C',
  'Build_HadronCollider_C',   // Particle Accelerator
  'Build_QuantumEncoder_C',
  'Build_Converter_C',
]);

const MACHINE_LABELS: Record<string, string> = {
  'Build_SmelterMk1_C': 'Smelter',
  'Build_FoundryMk1_C': 'Foundry',
  'Build_ConstructorMk1_C': 'Constructor',
  'Build_AssemblerMk1_C': 'Assembler',
  'Build_ManufacturerMk1_C': 'Manufacturer',
  'Build_OilRefinery_C': 'Refinery',
  'Build_Blender_C': 'Blender',
  'Build_Packager_C': 'Packager',
  'Build_HadronCollider_C': 'Particle Accelerator',
  'Build_QuantumEncoder_C': 'Quantum Encoder',
  'Build_Converter_C': 'Converter',
};

// Base power draw at 100% clock speed (MW). null = recipe-dependent / variable.
// Particle Accelerator, Quantum Encoder, and Converter have per-recipe power consumption.
export const BASE_POWER_MW: Record<string, number | null> = {
  'Build_SmelterMk1_C': 4,
  'Build_FoundryMk1_C': 16,
  'Build_ConstructorMk1_C': 4,
  'Build_AssemblerMk1_C': 15,
  'Build_ManufacturerMk1_C': 55,
  'Build_OilRefinery_C': 30,
  'Build_Blender_C': 75,
  'Build_Packager_C': 10,
  'Build_HadronCollider_C': null,
  'Build_QuantumEncoder_C': null,
  'Build_Converter_C': null,
};

// Known fluid item ClassNames — pipeline items that cannot be sunk or stored on belts.
// Derived from game data; MaxAmount is unreliable (many solids also stack to 50).
const KNOWN_FLUIDS = new Set([
  'Desc_LiquidOil_C',         // Crude Oil
  'Desc_Water_C',             // Water
  'Desc_NitrogenGas_C',       // Nitrogen Gas
  'Desc_HeavyOilResidue_C',   // Heavy Oil Residue
  'Desc_LiquidFuel_C',        // Fuel
  'Desc_LiquidTurboFuel_C',   // Turbofuel
  'Desc_LiquidBiofuel_C',     // Liquid Biofuel
  'Desc_AluminaSolution_C',   // Alumina Solution
  'Desc_SulfuricAcid_C',      // Sulfuric Acid
  'Desc_NitricAcid_C',        // Nitric Acid
  'Desc_DissolvedSilica_C',   // Dissolved Silica
  'Desc_RocketFuel_C',        // Rocket Fuel
  'Desc_IonizedFuel_C',       // Ionized Fuel
  'Desc_QuantumEnergy_C',     // Excited Photonic Matter
  'Desc_DarkEnergy_C',        // Dark Matter Residue
]);

function detectFluid(className: string): boolean {
  return KNOWN_FLUIDS.has(className);
}

export interface RecipeItem {
  className: string;
  name: string;
  ratePerMin: number;
  isFluid: boolean;
}

export interface NormalizedRecipe {
  className: string;
  name: string;
  category: string;
  isAlternate: boolean;
  unlocked: boolean;
  machineType: string;      // first MFG building ClassName
  machineLabel: string;     // human-readable
  ingredients: RecipeItem[];
  products: RecipeItem[];
}

export interface RecipeDb {
  recipes: NormalizedRecipe[];
  itemNames: Map<string, string>;         // className -> display name
  rawResourceClassNames: Set<string>;     // items never produced by any mfg recipe
  fluidClassNames: Set<string>;           // items detected as fluid
}

export async function buildRecipeDb(cfg: Config): Promise<RecipeDb> {
  const [recipesRaw, schematicsRaw] = await Promise.all([
    get(cfg, '/getRecipes') as Promise<any[]>,
    get(cfg, '/getSchematics') as Promise<any[]>,
  ]);

  // Build unlock state from schematics
  const recipeInAnySchematic = new Set<string>();
  const unlockedRecipeClassNames = new Set<string>();
  for (const s of schematicsRaw) {
    for (const r of s.Recipes ?? []) {
      recipeInAnySchematic.add(r.ClassName);
      if (s.Purchased) unlockedRecipeClassNames.add(r.ClassName);
    }
  }

  const recipes: NormalizedRecipe[] = [];
  const itemNames = new Map<string, string>();
  const producedClassNames = new Set<string>();

  for (const r of recipesRaw) {
    // Only manufacturing building recipes
    const mfgBuildings = (r.ProducedIn ?? []).filter((p: string) => MFG_BUILDINGS.has(p));
    if (mfgBuildings.length === 0) continue;
    // Skip seasonal event recipes
    if ((r.Events ?? []).length > 0) continue;
    // Skip unpackaging recipes — they create loops and aren't useful for forward planning
    if ((r.Name ?? '').startsWith('Unpackage')) continue;

    const ingredients: RecipeItem[] = (r.Ingredients ?? []).map((ing: any) => {
      itemNames.set(ing.ClassName, ing.Name);
      return {
        className: ing.ClassName,
        name: ing.Name,
        ratePerMin: ing.FactoryRate ?? 0,
        isFluid: detectFluid(ing.ClassName),
      };
    });

    const products: RecipeItem[] = (r.Products ?? []).map((p: any) => {
      itemNames.set(p.ClassName, p.Name);
      producedClassNames.add(p.ClassName);
      return {
        className: p.ClassName,
        name: p.Name,
        ratePerMin: p.FactoryRate ?? 0,
        isFluid: detectFluid(p.ClassName),
      };
    });

    const machineType = mfgBuildings[0];
    // A recipe is unlocked if it's in a purchased schematic, or not in any schematic at all
    const unlocked = !recipeInAnySchematic.has(r.ClassName) || unlockedRecipeClassNames.has(r.ClassName);

    recipes.push({
      className: r.ClassName,
      name: r.Name,
      category: r.Category ?? 'Unknown',
      isAlternate: r.ClassName?.includes('Alternate') ?? false,
      unlocked,
      machineType,
      machineLabel: MACHINE_LABELS[machineType] ?? machineType,
      ingredients,
      products,
    });
  }

  // Raw resources: items consumed by recipes but never produced by any mfg recipe
  const allConsumedClassNames = new Set<string>();
  for (const r of recipes) {
    for (const ing of r.ingredients) allConsumedClassNames.add(ing.className);
  }
  const rawResourceClassNames = new Set<string>(
    [...allConsumedClassNames].filter((cn) => !producedClassNames.has(cn))
  );

  // Fluid classNames: items detected as fluid anywhere in recipes
  const fluidClassNames = new Set<string>();
  for (const r of recipes) {
    for (const item of [...r.ingredients, ...r.products]) {
      if (item.isFluid) fluidClassNames.add(item.className);
    }
  }

  return { recipes, itemNames, rawResourceClassNames, fluidClassNames };
}

// BFS backward from target to find all reachable recipes.
// Limits the LP to the relevant subgraph.
export function reachableRecipes(recipes: NormalizedRecipe[], targetClassName: string): NormalizedRecipe[] {
  const producedBy = new Map<string, NormalizedRecipe[]>();
  for (const r of recipes) {
    for (const p of r.products) {
      const arr = producedBy.get(p.className) ?? [];
      arr.push(r);
      producedBy.set(p.className, arr);
    }
  }

  const needed = new Set<string>([targetClassName]);
  const result = new Map<string, NormalizedRecipe>();
  const queue = [targetClassName];

  while (queue.length > 0) {
    const item = queue.shift()!;
    for (const r of producedBy.get(item) ?? []) {
      if (result.has(r.className)) continue;
      result.set(r.className, r);
      for (const ing of r.ingredients) {
        if (!needed.has(ing.className)) {
          needed.add(ing.className);
          queue.push(ing.className);
        }
      }
    }
  }

  return [...result.values()];
}

export function formatRecipeDb(db: RecipeDb, opts: { unlockedOnly?: boolean; item?: string } = {}) {
  let recipes = db.recipes;
  if (opts.unlockedOnly) recipes = recipes.filter((r) => r.unlocked);
  if (opts.item) {
    const q = opts.item.toLowerCase();
    recipes = recipes.filter((r) =>
      r.products.some((p) => p.name.toLowerCase().includes(q) || p.className.toLowerCase().includes(q))
    );
  }

  const alternates = db.recipes.filter((r) => r.isAlternate);
  const summary = {
    total: recipes.length,
    unlocked: recipes.filter((r) => r.unlocked).length,
    alternates: {
      total: alternates.length,
      unlocked: alternates.filter((r) => r.unlocked).length,
    },
    byCategory: Object.fromEntries(
      Object.entries(
        recipes.reduce<Record<string, number>>((acc, r) => {
          acc[r.category] = (acc[r.category] ?? 0) + 1;
          return acc;
        }, {})
      ).sort((a, b) => b[1] - a[1])
    ),
  };

  return {
    summary,
    rawResources: [...db.rawResourceClassNames].map((cn) => ({
      className: cn,
      name: db.itemNames.get(cn) ?? cn,
    })),
    recipes,
  };
}
