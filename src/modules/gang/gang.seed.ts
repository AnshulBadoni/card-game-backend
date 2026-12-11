import { ICard } from "../cards/card.model.js";
import {
  GangAbilityId,
  GangCategory,
  GangEnemyModel,
  GangStageModel,
  GangTargeting,
  IGangWave,
} from "./gang.model.js";

const DEFAULT_ENEMIES = [
  {
    enemyId: "runner",
    name: "Street Runner",
    archetype: "runner" as const,
    maxHp: 65,
    damage: 10,
    moveSpeed: 0.72,
    attackSpeed: 1.2,
    attackRange: 0.45,
    armor: 0,
    baseDamage: 10,
    rewardValue: 12,
    targeting: "nearest_blocker" as const,
    abilities: ["rush"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "gang_member",
    name: "Gang Member",
    archetype: "gang_member" as const,
    maxHp: 115,
    damage: 16,
    moveSpeed: 0.44,
    attackSpeed: 1.0,
    attackRange: 0.5,
    armor: 0.05,
    baseDamage: 15,
    rewardValue: 15,
    targeting: "nearest_blocker" as const,
    abilities: [],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "bruiser",
    name: "Heavy Bruiser",
    archetype: "bruiser" as const,
    maxHp: 260,
    damage: 28,
    moveSpeed: 0.28,
    attackSpeed: 0.7,
    attackRange: 0.55,
    armor: 0.2,
    baseDamage: 25,
    rewardValue: 25,
    targeting: "nearest_blocker" as const,
    abilities: ["heavy_slam"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "shield_carrier",
    name: "Shield Carrier",
    archetype: "shield_carrier" as const,
    maxHp: 220,
    damage: 15,
    moveSpeed: 0.34,
    attackSpeed: 0.85,
    attackRange: 0.5,
    armor: 0.45,
    baseDamage: 20,
    rewardValue: 22,
    targeting: "nearest_blocker" as const,
    abilities: ["front_shield"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "ranged_attacker",
    name: "Ranged Gunner",
    archetype: "ranged_attacker" as const,
    maxHp: 95,
    damage: 18,
    moveSpeed: 0.38,
    attackSpeed: 0.9,
    attackRange: 3.2,
    armor: 0,
    baseDamage: 15,
    rewardValue: 18,
    targeting: "ranged_front" as const,
    abilities: ["suppressive_fire"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "saboteur",
    name: "Crew Saboteur",
    archetype: "saboteur" as const,
    maxHp: 110,
    damage: 14,
    moveSpeed: 0.58,
    attackSpeed: 1.0,
    attackRange: 1.4,
    armor: 0.05,
    baseDamage: 15,
    rewardValue: 20,
    targeting: "support_priority" as const,
    abilities: ["disable_unit"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "elite_gang_member",
    name: "Elite Enforcer",
    archetype: "elite_gang_member" as const,
    maxHp: 340,
    damage: 32,
    moveSpeed: 0.42,
    attackSpeed: 1.1,
    attackRange: 0.7,
    armor: 0.25,
    baseDamage: 30,
    rewardValue: 35,
    targeting: "nearest_blocker" as const,
    abilities: ["battle_rage"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
    },
  },
  {
    enemyId: "boss",
    name: "Syndicate Boss",
    archetype: "boss" as const,
    maxHp: 900,
    damage: 45,
    moveSpeed: 0.24,
    attackSpeed: 0.85,
    attackRange: 1.1,
    armor: 0.3,
    baseDamage: 50,
    rewardValue: 80,
    targeting: "nearest_blocker" as const,
    abilities: ["shockwave_slam", "phase_rage"],
    animations: {
      walk: "/gang_members/animations/g1_walking.gif",
      attack: "/gang_members/animations/g1_punch.gif",
      hit: "/gang_members/animations/g1_taking_punch.gif",
      special: "/gang_members/animations/g1_punch.gif",
    },
  },
];

function buildWavesForStage(stageIdx: number, includeRanged: boolean, includeSaboteur: boolean): IGangWave[] {
  const diffBase = 1 + stageIdx * 0.14;
  const makeSpawns = (
    groups: { enemyId: string; count: number; interval: number; start?: number }[],
    seed: number
  ) => {
    const out: { enemyId: string; lane: number; delay: number }[] = [];
    for (const g of groups) {
      const start = g.start ?? 0.5;
      for (let i = 0; i < g.count; i++) {
        out.push({
          enemyId: g.enemyId,
          lane: (i * 2 + seed + Math.floor(i / 2)) % 5,
          delay: Number((start + i * g.interval).toFixed(2)),
        });
      }
    }
    return out.sort((a, b) => a.delay - b.delay);
  };

  return [
    {
      waveNumber: 1,
      title: "Perimeter Probe",
      difficultyMultiplier: Number(diffBase.toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 25,
      spawns: makeSpawns([{ enemyId: "gang_member", count: 3 + Math.floor(stageIdx / 3), interval: 2.5 }], 1),
    },
    {
      waveNumber: 2,
      title: "Street Pressure",
      difficultyMultiplier: Number((diffBase * 1.04).toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 25,
      spawns: makeSpawns([{ enemyId: "gang_member", count: 5 + Math.floor(stageIdx / 3), interval: 2.1 }], 2),
    },
    {
      waveNumber: 3,
      title: "Fast Runners",
      difficultyMultiplier: Number((diffBase * 1.08).toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 30,
      spawns: makeSpawns(
        [
          { enemyId: "gang_member", count: 4, interval: 2.2 },
          { enemyId: "runner", count: 3 + Math.floor(stageIdx / 2), interval: 2.0, start: 1.5 },
        ],
        0
      ),
    },
    {
      waveNumber: 4,
      title: "Armored Front",
      difficultyMultiplier: Number((diffBase * 1.12).toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 30,
      spawns: makeSpawns(
        [
          { enemyId: "shield_carrier", count: 2 + Math.floor(stageIdx / 3), interval: 3.5 },
          { enemyId: "gang_member", count: 4, interval: 2.0, start: 1.2 },
        ],
        3
      ),
    },
    {
      waveNumber: 5,
      title: "Mid-Stage Surge",
      difficultyMultiplier: Number((diffBase * 1.18).toFixed(2)),
      isEliteWave: true,
      isBossWave: false,
      completionEnergyBonus: 45,
      spawns: makeSpawns(
        [
          { enemyId: "bruiser", count: 2, interval: 4.0 },
          { enemyId: "runner", count: 4, interval: 1.9, start: 1.0 },
          ...(includeRanged ? [{ enemyId: "ranged_attacker", count: 2, interval: 3.5, start: 2.2 }] : []),
        ],
        1
      ),
    },
    {
      waveNumber: 6,
      title: "Heavy Breakers",
      difficultyMultiplier: Number((diffBase * 1.22).toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 35,
      spawns: makeSpawns(
        [
          { enemyId: "bruiser", count: 3, interval: 3.2 },
          { enemyId: "shield_carrier", count: 2, interval: 3.4, start: 1.4 },
          ...(includeSaboteur ? [{ enemyId: "saboteur", count: 2, interval: 4.2, start: 2.0 }] : []),
        ],
        4
      ),
    },
    {
      waveNumber: 7,
      title: "Crossfire Formation",
      difficultyMultiplier: Number((diffBase * 1.28).toFixed(2)),
      isEliteWave: false,
      isBossWave: false,
      completionEnergyBonus: 40,
      spawns: makeSpawns(
        [
          { enemyId: "gang_member", count: 5, interval: 1.7 },
          { enemyId: "runner", count: 4, interval: 1.8, start: 0.9 },
          { enemyId: includeRanged ? "ranged_attacker" : "shield_carrier", count: 3, interval: 2.8, start: 1.5 },
        ],
        2
      ),
    },
    {
      waveNumber: 8,
      title: "Elite Vanguard",
      difficultyMultiplier: Number((diffBase * 1.34).toFixed(2)),
      isEliteWave: true,
      isBossWave: false,
      completionEnergyBonus: 45,
      spawns: makeSpawns(
        [
          { enemyId: "elite_gang_member", count: 2 + Math.floor(stageIdx / 4), interval: 4.0 },
          { enemyId: "bruiser", count: 2, interval: 3.5, start: 1.5 },
          { enemyId: "runner", count: 5, interval: 1.6, start: 0.8 },
        ],
        0
      ),
    },
    {
      waveNumber: 9,
      title: "All-Out Assault",
      difficultyMultiplier: Number((diffBase * 1.4).toFixed(2)),
      isEliteWave: true,
      isBossWave: false,
      completionEnergyBonus: 55,
      spawns: makeSpawns(
        [
          { enemyId: "elite_gang_member", count: 2, interval: 3.5 },
          { enemyId: "shield_carrier", count: 3, interval: 2.8, start: 1.0 },
          ...(includeSaboteur ? [{ enemyId: "saboteur", count: 2, interval: 3.6, start: 1.8 }] : []),
          { enemyId: "runner", count: 5, interval: 1.5, start: 0.7 },
        ],
        3
      ),
    },
    {
      waveNumber: 10,
      title: "Syndicate Boss Showdown",
      difficultyMultiplier: Number((diffBase * 1.48).toFixed(2)),
      isEliteWave: true,
      isBossWave: true,
      completionEnergyBonus: 0,
      spawns: makeSpawns(
        [
          { enemyId: "shield_carrier", count: 2, interval: 3.2, start: 0.6 },
          { enemyId: "gang_member", count: 4, interval: 2.0, start: 1.2 },
          ...(includeRanged ? [{ enemyId: "ranged_attacker", count: 2, interval: 3.0, start: 2.0 }] : []),
          { enemyId: "boss", count: 1, interval: 1.0, start: 4.5 },
        ],
        2
      ),
    },
  ];
}

const CAMPAIGN_STAGES = [
  {
    stageId: "area1-stage1",
    areaId: "south-beach-riot",
    areaName: "Area 1: South Beach Riot",
    areaOrder: 1,
    stageNumber: 1,
    name: "Boardwalk Entry",
    description: "Hold the outer beach street against initial gang scouts and runners.",
    difficulty: "Normal" as const,
    unlockRequirementStageId: null,
    firstClearReward: { coins: 160, exp: 120 },
    repeatReward: { coins: 85, exp: 70 },
    blockedTiles: [] as { lane: number; col: number }[],
    specialTiles: [{ lane: 2, col: 1, effect: "energy_pad" as const }],
    includeRanged: false,
    includeSaboteur: false,
  },
  {
    stageId: "area1-stage2",
    areaId: "south-beach-riot",
    areaName: "Area 1: South Beach Riot",
    areaOrder: 1,
    stageNumber: 2,
    name: "Pier Barricade",
    description: "Armored shield carriers join the assault along the boardwalk.",
    difficulty: "Normal" as const,
    unlockRequirementStageId: "area1-stage1",
    firstClearReward: { coins: 200, exp: 150 },
    repeatReward: { coins: 105, exp: 85 },
    blockedTiles: [{ lane: 0, col: 4 }],
    specialTiles: [{ lane: 3, col: 2, effect: "damage_boost" as const }],
    includeRanged: false,
    includeSaboteur: false,
  },
  {
    stageId: "area2-stage1",
    areaId: "downtown-takeover",
    areaName: "Area 2: Downtown Takeover",
    areaOrder: 2,
    stageNumber: 1,
    name: "Commerce Strip",
    description: "Ranged gunners open fire from downrange. Protect your frontline tanks.",
    difficulty: "Hard" as const,
    unlockRequirementStageId: "area1-stage2",
    firstClearReward: { coins: 240, exp: 180 },
    repeatReward: { coins: 125, exp: 100 },
    blockedTiles: [{ lane: 2, col: 5 }],
    specialTiles: [{ lane: 1, col: 1, effect: "energy_pad" as const }],
    includeRanged: true,
    includeSaboteur: false,
  },
  {
    stageId: "area2-stage2",
    areaId: "downtown-takeover",
    areaName: "Area 2: Downtown Takeover",
    areaOrder: 2,
    stageNumber: 2,
    name: "Metro Overpass",
    description: "Multi-lane bruiser pushes backed by ranged gunfire.",
    difficulty: "Hard" as const,
    unlockRequirementStageId: "area2-stage1",
    firstClearReward: { coins: 280, exp: 210 },
    repeatReward: { coins: 145, exp: 115 },
    blockedTiles: [{ lane: 1, col: 4 }, { lane: 3, col: 4 }],
    specialTiles: [{ lane: 2, col: 2, effect: "damage_boost" as const }],
    includeRanged: true,
    includeSaboteur: false,
  },
  {
    stageId: "area3-stage1",
    areaId: "industrial-district",
    areaName: "Area 3: Industrial District",
    areaOrder: 3,
    stageNumber: 1,
    name: "Foundry Yard",
    description: "Saboteurs infiltrate the yard to disable support units.",
    difficulty: "Hard" as const,
    unlockRequirementStageId: "area2-stage2",
    firstClearReward: { coins: 320, exp: 240 },
    repeatReward: { coins: 165, exp: 130 },
    blockedTiles: [{ lane: 4, col: 5 }],
    specialTiles: [{ lane: 0, col: 1, effect: "energy_pad" as const }],
    includeRanged: true,
    includeSaboteur: true,
  },
  {
    stageId: "area3-stage2",
    areaId: "industrial-district",
    areaName: "Area 3: Industrial District",
    areaOrder: 3,
    stageNumber: 2,
    name: "Cargo Docks",
    description: "Heavy bruisers and elite enforcers storm the container lanes.",
    difficulty: "Extreme" as const,
    unlockRequirementStageId: "area3-stage1",
    firstClearReward: { coins: 360, exp: 280 },
    repeatReward: { coins: 185, exp: 150 },
    blockedTiles: [{ lane: 2, col: 4 }, { lane: 2, col: 5 }],
    specialTiles: [{ lane: 1, col: 2, effect: "damage_boost" as const }],
    includeRanged: true,
    includeSaboteur: true,
  },
  {
    stageId: "area4-stage1",
    areaId: "neon-nightclub",
    areaName: "Area 4: Neon Nightclub",
    areaOrder: 4,
    stageNumber: 1,
    name: "VIP Entrance",
    description: "Defend the club's main entrance under heavy neon crossfire.",
    difficulty: "Extreme" as const,
    unlockRequirementStageId: "area3-stage2",
    firstClearReward: { coins: 400, exp: 320 },
    repeatReward: { coins: 205, exp: 170 },
    blockedTiles: [{ lane: 0, col: 5 }],
    specialTiles: [
      { lane: 2, col: 1, effect: "energy_pad" as const },
      { lane: 3, col: 2, effect: "damage_boost" as const },
    ],
    includeRanged: true,
    includeSaboteur: true,
  },
  {
    stageId: "area5-stage1",
    areaId: "the-underground",
    areaName: "Area 5: The Underground",
    areaOrder: 5,
    stageNumber: 1,
    name: "Syndicate Vault",
    description: "The final syndicate stronghold. Survive all 10 waves and defeat the Boss.",
    difficulty: "Boss" as const,
    unlockRequirementStageId: "area4-stage1",
    firstClearReward: { coins: 520, exp: 420 },
    repeatReward: { coins: 260, exp: 220 },
    blockedTiles: [{ lane: 1, col: 5 }, { lane: 3, col: 5 }],
    specialTiles: [
      { lane: 2, col: 1, effect: "energy_pad" as const },
      { lane: 2, col: 2, effect: "damage_boost" as const },
    ],
    includeRanged: true,
    includeSaboteur: true,
  },
];

export async function ensureGangModeSeeded(): Promise<void> {
  const enemyCount = await GangEnemyModel.countDocuments();
  if (enemyCount === 0) {
    await GangEnemyModel.insertMany(DEFAULT_ENEMIES);
  }

  const stageCount = await GangStageModel.countDocuments();
  if (stageCount === 0) {
    const docs = CAMPAIGN_STAGES.map((s, idx) => ({
      stageId: s.stageId,
      areaId: s.areaId,
      areaName: s.areaName,
      areaOrder: s.areaOrder,
      stageNumber: s.stageNumber,
      name: s.name,
      description: s.description,
      backgroundUrl: "/streets/place_1.png",
      difficulty: s.difficulty,
      unlockRequirementStageId: s.unlockRequirementStageId,
      prepSeconds: 6,
      startingEnergy: 100,
      maxEnergy: 500,
      energyRegenPerSec: 10,
      baseMaxHp: 100,
      blockedTiles: s.blockedTiles,
      specialTiles: s.specialTiles,
      waves: buildWavesForStage(idx, s.includeRanged, s.includeSaboteur),
      firstClearReward: s.firstClearReward,
      repeatReward: s.repeatReward,
      bonusObjective: "Keep Base HP at 80% or higher",
      published: true,
    }));
    await GangStageModel.insertMany(docs);
  }
}

/**
 * Generates deterministic Gang Mode combat properties for any existing Card
 * without arbitrarily reinterpreting FACE/ASS/KINK/BUST/NASTY/POP.
 * Derived cleanly from Rarity and CardType, and overridable per card in Admin Studio.
 */
export function getDefaultGangCardConfig(card: Pick<ICard, "_id" | "rarity" | "cardType">) {
  const rarityScale =
    card.rarity === "Legendary"
      ? 1.35
      : card.rarity === "Epic"
      ? 1.2
      : card.rarity === "Rare"
      ? 1.1
      : 1.0;

  let category: GangCategory = "Attacker";
  let deploymentCost = 55;
  let deployCooldown = 5.0;
  let maxHp = Math.round(180 * rarityScale);
  let damage = Math.round(28 * rarityScale);
  let attackSpeed = 1.05;
  let attackRange = 3.5;
  let targetingBehavior: GangTargeting = "nearest";
  let abilityId: GangAbilityId = "rapid_fire";
  let abilityCooldown = 10;
  let abilityCost = 25;

  switch (card.cardType) {
    case "MILF":
      category = "Tank";
      deploymentCost = 70;
      deployCooldown = 6.5;
      maxHp = Math.round(360 * rarityScale);
      damage = Math.round(20 * rarityScale);
      attackSpeed = 0.85;
      attackRange = 1.25;
      abilityId = "shield";
      abilityCooldown = 11;
      break;
    case "BRAT":
      category = "Control";
      deploymentCost = 60;
      deployCooldown = 5.5;
      maxHp = Math.round(170 * rarityScale);
      damage = Math.round(22 * rarityScale);
      attackSpeed = 1.1;
      attackRange = 4.2;
      targetingBehavior = "highest_hp";
      abilityId = "freeze";
      abilityCooldown = 12;
      break;
    case "CUMSLUT":
      category = "Specialist";
      deploymentCost = 85;
      deployCooldown = 7.5;
      maxHp = Math.round(210 * rarityScale);
      damage = Math.round(36 * rarityScale);
      attackSpeed = 0.95;
      attackRange = 5.5;
      targetingBehavior = "lane_all";
      abilityId = "lane_strike";
      abilityCooldown = 14;
      abilityCost = 35;
      break;
    case "UNCLASSIFIED":
      category = "Support";
      deploymentCost = 50;
      deployCooldown = 5.0;
      maxHp = Math.round(190 * rarityScale);
      damage = Math.round(14 * rarityScale);
      attackSpeed = 0.9;
      attackRange = 3.0;
      abilityId = "healing_aura";
      abilityCooldown = 10;
      break;
    case "SLUT":
    default:
      category = "Attacker";
      deploymentCost = 55;
      deployCooldown = 4.5;
      maxHp = Math.round(165 * rarityScale);
      damage = Math.round(32 * rarityScale);
      attackSpeed = 1.25;
      attackRange = 4.5;
      abilityId = "rapid_fire";
      abilityCooldown = 9;
      break;
  }

  return {
    cardId: card._id.toString(),
    category,
    deploymentCost,
    deployCooldown,
    maxHp,
    damage,
    attackSpeed,
    attackRange,
    movementBehavior: "stationary" as const,
    targetingBehavior,
    abilityId,
    abilityCooldown,
    abilityCost,
    animations: {
      idle: "/heros/animations/h1_walking.gif",
      attack: "/heros/animations/h1_punch.gif",
    },
  };
}
