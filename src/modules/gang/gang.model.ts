import mongoose, { Document, Schema } from "mongoose";

export type GangCategory = "Attacker" | "Tank" | "Support" | "Control" | "Specialist";

export type GangTargeting =
  | "nearest"
  | "lowest_hp"
  | "highest_hp"
  | "backline"
  | "lane_all";

export type GangAbilityId =
  | "rapid_fire"
  | "explosive_shot"
  | "freeze"
  | "poison"
  | "healing_aura"
  | "energy_boost"
  | "shield"
  | "piercing_shot"
  | "lane_strike"
  | "knockback"
  | "critical_strike";

export type EnemyArchetype =
  | "runner"
  | "gang_member"
  | "bruiser"
  | "shield_carrier"
  | "ranged_attacker"
  | "saboteur"
  | "elite_gang_member"
  | "boss";

export type TileTerrainType = "empty" | "blocked" | "special";

export interface IGangEnemy extends Document {
  enemyId: string;
  name: string;
  archetype: EnemyArchetype;
  maxHp: number;
  damage: number;
  moveSpeed: number; // columns per second (0..9 grid)
  attackSpeed: number; // attacks per second
  attackRange: number; // in grid columns
  armor: number; // flat/percentage mitigation 0..0.75
  baseDamage: number; // damage dealt to player base on breach
  rewardValue: number; // bonus energy on kill
  targeting: "nearest_blocker" | "support_priority" | "ranged_front";
  abilities: string[];
  animations: {
    walk: string;
    attack: string;
    hit: string;
    special?: string;
  };
}

const gangEnemySchema = new Schema<IGangEnemy>(
  {
    enemyId: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    archetype: {
      type: String,
      enum: [
        "runner",
        "gang_member",
        "bruiser",
        "shield_carrier",
        "ranged_attacker",
        "saboteur",
        "elite_gang_member",
        "boss",
      ],
      required: true,
    },
    maxHp: { type: Number, required: true, min: 1 },
    damage: { type: Number, required: true, min: 0 },
    moveSpeed: { type: Number, required: true, min: 0.05 },
    attackSpeed: { type: Number, required: true, min: 0.1 },
    attackRange: { type: Number, required: true, min: 0.2 },
    armor: { type: Number, default: 0, min: 0, max: 0.8 },
    baseDamage: { type: Number, required: true, min: 1 },
    rewardValue: { type: Number, default: 10, min: 0 },
    targeting: {
      type: String,
      enum: ["nearest_blocker", "support_priority", "ranged_front"],
      default: "nearest_blocker",
    },
    abilities: { type: [String], default: [] },
    animations: {
      walk: { type: String, default: "/gang_members/animations/g1_walking.gif" },
      attack: { type: String, default: "/gang_members/animations/g1_punch.gif" },
      hit: { type: String, default: "/gang_members/animations/g1_taking_punch.gif" },
      special: { type: String, default: "/gang_members/animations/g1_punch.gif" },
    },
  },
  { timestamps: true }
);

export const GangEnemyModel = mongoose.model<IGangEnemy>("GangEnemy", gangEnemySchema);

export interface IWaveSpawn {
  enemyId: string;
  lane: number; // 0..4
  delay: number; // seconds from wave start
}

export interface IGangWave {
  waveNumber: number;
  title: string;
  difficultyMultiplier: number;
  isEliteWave: boolean;
  isBossWave: boolean;
  completionEnergyBonus: number;
  spawns: IWaveSpawn[];
}

export interface IGangStage extends Document {
  stageId: string;
  areaId: string;
  areaName: string;
  areaOrder: number;
  stageNumber: number;
  name: string;
  description: string;
  backgroundUrl: string;
  difficulty: "Normal" | "Hard" | "Extreme" | "Boss";
  unlockRequirementStageId?: string | null;
  prepSeconds: number;
  startingEnergy: number;
  maxEnergy: number;
  energyRegenPerSec: number;
  baseMaxHp: number;
  blockedTiles: { lane: number; col: number }[];
  specialTiles: { lane: number; col: number; effect: "energy_pad" | "damage_boost" }[];
  waves: IGangWave[];
  firstClearReward: { coins: number; exp: number };
  repeatReward: { coins: number; exp: number };
  bonusObjective: string;
  published: boolean;
}

const gangStageSchema = new Schema<IGangStage>(
  {
    stageId: { type: String, required: true, unique: true, index: true },
    areaId: { type: String, required: true, index: true },
    areaName: { type: String, required: true },
    areaOrder: { type: Number, required: true, min: 1 },
    stageNumber: { type: Number, required: true, min: 1 },
    name: { type: String, required: true },
    description: { type: String, default: "" },
    backgroundUrl: { type: String, default: "/streets/place_1.png" },
    difficulty: {
      type: String,
      enum: ["Normal", "Hard", "Extreme", "Boss"],
      default: "Normal",
    },
    unlockRequirementStageId: { type: String, default: null },
    prepSeconds: { type: Number, default: 6, min: 2, max: 30 },
    startingEnergy: { type: Number, default: 100, min: 20 },
    maxEnergy: { type: Number, default: 500, min: 100 },
    energyRegenPerSec: { type: Number, default: 10, min: 1 },
    baseMaxHp: { type: Number, default: 100, min: 20 },
    blockedTiles: {
      type: [{ lane: Number, col: Number }],
      default: [],
    },
    specialTiles: {
      type: [
        {
          lane: Number,
          col: Number,
          effect: { type: String, enum: ["energy_pad", "damage_boost"] },
        },
      ],
      default: [],
    },
    waves: {
      type: [
        {
          waveNumber: { type: Number, required: true },
          title: { type: String, default: "Wave" },
          difficultyMultiplier: { type: Number, default: 1.0, min: 0.5 },
          isEliteWave: { type: Boolean, default: false },
          isBossWave: { type: Boolean, default: false },
          completionEnergyBonus: { type: Number, default: 25, min: 0 },
          spawns: [
            {
              enemyId: { type: String, required: true },
              lane: { type: Number, required: true, min: 0, max: 4 },
              delay: { type: Number, required: true, min: 0 },
            },
          ],
        },
      ],
      default: [],
    },
    firstClearReward: {
      coins: { type: Number, required: true, min: 0 },
      exp: { type: Number, required: true, min: 0 },
    },
    repeatReward: {
      coins: { type: Number, required: true, min: 0 },
      exp: { type: Number, required: true, min: 0 },
    },
    bonusObjective: { type: String, default: "Keep Base HP above 80%" },
    published: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const GangStageModel = mongoose.model<IGangStage>("GangStage", gangStageSchema);

export interface IGangCardConfig extends Document {
  cardId: mongoose.Types.ObjectId;
  category: GangCategory;
  deploymentCost: number;
  deployCooldown: number;
  maxHp: number;
  damage: number;
  attackSpeed: number; // attacks per second
  attackRange: number; // columns (1..9)
  movementBehavior: "stationary" | "forward_guard";
  targetingBehavior: GangTargeting;
  abilityId: GangAbilityId;
  abilityCooldown: number;
  abilityCost: number;
  animations: {
    idle: string;
    attack: string;
  };
}

const gangCardConfigSchema = new Schema<IGangCardConfig>(
  {
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, unique: true, index: true },
    category: {
      type: String,
      enum: ["Attacker", "Tank", "Support", "Control", "Specialist"],
      required: true,
    },
    deploymentCost: { type: Number, required: true, min: 10 },
    deployCooldown: { type: Number, required: true, min: 1 },
    maxHp: { type: Number, required: true, min: 20 },
    damage: { type: Number, required: true, min: 0 },
    attackSpeed: { type: Number, required: true, min: 0.1 },
    attackRange: { type: Number, required: true, min: 0.5, max: 9 },
    movementBehavior: {
      type: String,
      enum: ["stationary", "forward_guard"],
      default: "stationary",
    },
    targetingBehavior: {
      type: String,
      enum: ["nearest", "lowest_hp", "highest_hp", "backline", "lane_all"],
      default: "nearest",
    },
    abilityId: {
      type: String,
      enum: [
        "rapid_fire",
        "explosive_shot",
        "freeze",
        "poison",
        "healing_aura",
        "energy_boost",
        "shield",
        "piercing_shot",
        "lane_strike",
        "knockback",
        "critical_strike",
      ],
      required: true,
    },
    abilityCooldown: { type: Number, required: true, min: 2 },
    abilityCost: { type: Number, default: 25, min: 0 },
    animations: {
      idle: { type: String, default: "/heros/animations/h1_walking.gif" },
      attack: { type: String, default: "/heros/animations/h1_punch.gif" },
    },
  },
  { timestamps: true }
);

export const GangCardConfigModel = mongoose.model<IGangCardConfig>(
  "GangCardConfig",
  gangCardConfigSchema
);

export interface GangMatchUnit {
  unitId: string;
  cardId: string;
  name: string;
  portraitUrl: string;
  rarity: string;
  category: GangCategory;
  lane: number; // 0..4
  col: number; // 0..8
  hp: number;
  maxHp: number;
  damage: number;
  attackSpeed: number;
  attackRange: number;
  targetingBehavior: GangTargeting;
  abilityId: GangAbilityId;
  abilityCooldown: number;
  abilityCost: number;
  attackTimer: number;
  abilityTimer: number;
  rapidFireTimer: number;
  shieldTimer: number;
  disabledTimer: number;
  animState: "idle" | "attack";
  animTimer: number;
  animations: { idle: string; attack: string };
}

export interface GangMatchEnemy {
  instanceId: string;
  enemyId: string;
  name: string;
  archetype: EnemyArchetype;
  lane: number; // 0..4
  x: number; // 0.0 (base) .. 9.0 (spawn right edge)
  hp: number;
  maxHp: number;
  damage: number;
  moveSpeed: number;
  attackSpeed: number;
  attackRange: number;
  armor: number;
  baseDamage: number;
  rewardValue: number;
  targeting: "nearest_blocker" | "support_priority" | "ranged_front";
  attackTimer: number;
  specialTimer: number;
  slowTimer: number;
  stunTimer: number;
  poisonTimer: number;
  poisonDps: number;
  hitTimer: number;
  animState: "walk" | "attack" | "hit";
  animations: { walk: string; attack: string; hit: string; special?: string };
}

export interface GangMatchProjectile {
  id: string;
  lane: number;
  x: number;
  speed: number;
  damage: number;
  piercing: boolean;
  explosiveRadius: number;
  hitEnemyIds: string[];
  applyFreezeSec?: number;
  applyPoisonSec?: number;
  applyKnockback?: number;
  color: string;
}

export interface GangMatchEvent {
  id: string;
  type: "damage" | "heal" | "crit" | "ability" | "wave" | "breach" | "kill";
  lane: number;
  x: number;
  text: string;
  ttl: number;
}

export interface IGangMatch extends Document {
  userId: mongoose.Types.ObjectId;
  stageId: string;
  deckCardIds: string[];
  status: "preparing" | "active" | "paused" | "victory" | "defeat" | "abandoned";
  energy: number;
  maxEnergy: number;
  energyRegenPerSec: number;
  baseHealth: number;
  maxBaseHealth: number;
  currentWave: number; // 1..N
  totalWaves: number;
  prepTimer: number;
  waveElapsed: number;
  spawnCursor: number;
  waveBannerTimer: number;
  speedMultiplier: 1 | 2;
  simTime: number;
  lastTickAt: Date;
  processedActionKeys: string[];
  cardCooldowns: Map<string, number>;
  friendlyUnits: GangMatchUnit[];
  enemies: GangMatchEnemy[];
  projectiles: GangMatchProjectile[];
  recentEvents: GangMatchEvent[];
  enemiesDefeated: number;
  damageDealt: number;
  rewardClaimed: boolean;
  result?: {
    outcome: "victory" | "defeat" | "abandoned";
    rewardCoins: number;
    rewardExp: number;
    firstClear: boolean;
    firstDefeat: boolean;
    bonusAchieved: boolean;
    completedAt: Date;
  };
}

const gangMatchSchema = new Schema<IGangMatch>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    stageId: { type: String, required: true, index: true },
    deckCardIds: { type: [String], required: true },
    status: {
      type: String,
      enum: ["preparing", "active", "paused", "victory", "defeat", "abandoned"],
      default: "preparing",
      index: true,
    },
    energy: { type: Number, required: true, default: 100, min: 0 },
    maxEnergy: { type: Number, required: true, default: 500 },
    energyRegenPerSec: { type: Number, required: true, default: 10 },
    baseHealth: { type: Number, required: true, default: 100, min: 0 },
    maxBaseHealth: { type: Number, required: true, default: 100 },
    currentWave: { type: Number, default: 1, min: 1 },
    totalWaves: { type: Number, default: 10, min: 1 },
    prepTimer: { type: Number, default: 6, min: 0 },
    waveElapsed: { type: Number, default: 0, min: 0 },
    spawnCursor: { type: Number, default: 0, min: 0 },
    waveBannerTimer: { type: Number, default: 0, min: 0 },
    speedMultiplier: { type: Number, enum: [1, 2], default: 1 },
    simTime: { type: Number, default: 0, min: 0 },
    lastTickAt: { type: Date, default: Date.now },
    processedActionKeys: { type: [String], default: [] },
    cardCooldowns: { type: Map, of: Number, default: () => new Map() },
    friendlyUnits: { type: [Object], default: [] },
    enemies: { type: [Object], default: [] },
    projectiles: { type: [Object], default: [] },
    recentEvents: { type: [Object], default: [] },
    enemiesDefeated: { type: Number, default: 0, min: 0 },
    damageDealt: { type: Number, default: 0, min: 0 },
    rewardClaimed: { type: Boolean, default: false },
    result: {
      type: {
        outcome: { type: String, enum: ["victory", "defeat", "abandoned"] },
        rewardCoins: Number,
        rewardExp: Number,
        firstClear: Boolean,
        firstDefeat: Boolean,
        bonusAchieved: Boolean,
        completedAt: Date,
      },
      default: undefined,
    },
  },
  { timestamps: true }
);

export const GangMatchModel = mongoose.model<IGangMatch>("GangMatch", gangMatchSchema);

export interface IGangPlayerProgress extends Document {
  userId: mongoose.Types.ObjectId;
  unlockedStageIds: string[];
  completedStageIds: string[];
  firstClearClaimedIds: string[];
  bestByStage: Map<string, { bestBaseHp: number; bestWave: number; clears: number; losses?: number }>;
  achievements: string[];
  totalWins: number;
  totalMatches: number;
  totalEnemiesDefeated: number;
}

const gangPlayerProgressSchema = new Schema<IGangPlayerProgress>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
    unlockedStageIds: { type: [String], default: ["area1-stage1"] },
    completedStageIds: { type: [String], default: [] },
    firstClearClaimedIds: { type: [String], default: [] },
    bestByStage: {
      type: Map,
      of: new Schema(
        {
          bestBaseHp: { type: Number, default: 0 },
          bestWave: { type: Number, default: 0 },
          clears: { type: Number, default: 0 },
          losses: { type: Number, default: 0 },
        },
        { _id: false }
      ),
      default: () => new Map(),
    },
    achievements: { type: [String], default: [] },
    totalWins: { type: Number, default: 0, min: 0 },
    totalMatches: { type: Number, default: 0, min: 0 },
    totalEnemiesDefeated: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

export const GangPlayerProgressModel = mongoose.model<IGangPlayerProgress>(
  "GangPlayerProgress",
  gangPlayerProgressSchema
);
