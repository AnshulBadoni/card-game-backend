import mongoose, { Document, Schema } from "mongoose";

export interface ILevelRewardTier {
  label: string;
  minGold: number;
  maxGold: number;
  probabilityWeight: number;
  enabled: boolean;
}

export interface IBotRankConfig {
  rankId: string;
  name: string;
  requiredLevel: number;
  description: string;
  difficulties: string[];
  botIds: string[];
  showcaseBotId?: string;
  enabled: boolean;
}

export interface IRarityUnlockConfig {
  rarity: string;
  requiredLevel: number;
  marketAvailable: boolean;
  showcaseCardId?: string;
  enabled: boolean;
}

export interface IEnergyBundleConfig {
  id: string;
  energy: number;
  goldCost: number;
  enabled: boolean;
}

export interface IUpgradeThreshold {
  accountLevel: number;
  maxCardLevel: number;
}

export interface ICharacterSceneConfig {
  sceneId: string;
  name: string;
  cardId: string;
  category: "victory" | "defeat" | "other";
  requiredCardLevel: number;
  assetUrl: string;
  enabled: boolean;
}

export interface ILevelMilestoneReward { level: number; type: "gold" | "card" | "avatar"; quantity: number; cardId?: string; avatarId?: string; enabled: boolean; }

export interface IProgressionConfig extends Document {
  configKey: string;
  expPerLevel: number;
  levelGoldPerLevelScale: number;
  levelRewardTiers: ILevelRewardTier[];
  levelMilestoneRewards: ILevelMilestoneReward[];
  botRanks: IBotRankConfig[];
  rarityUnlocks: IRarityUnlockConfig[];
  rarityBasePrices?: {
    Common: number;
    Rare: number;
    Epic: number;
    Legendary: number;
  };
  pricingFormula?: {
    ovrReference: number;
    ovrExponent: number;
    ovrMinMult: number;
    ovrMaxMult: number;
    maxStatWeight: number;
    top2Weight: number;
    specRatePerPoint: number;
    maxSpecPremium: number;
    minPrice: number;
  };
  energy: {
    initialEnergy: number;
    maxEnergy: number;
    regenAmount: number;
    regenIntervalMinutes: number;
    regenEnabled: boolean;
    offlinePracticeFree: boolean;
    energyRateGold: number;
    activityCosts: {
      normal_ai: number;
      intermediate_ai: number;
      advanced_ai: number;
      expert_ai: number;
      story: number;
      major_story: number;
      boss_story: number;
      tournament: number;
      survival: number;
      pvp: number;
      gang: number;
    };
    bundles: IEnergyBundleConfig[];
  };
  cardUpgrades: {
    thresholds: IUpgradeThreshold[];
    baseCost: number;
    costStep: number;
    costOverrides: Map<string, number>;
  };
  scenes: ICharacterSceneConfig[];
  updatedAt: Date;
}

const progressionConfigSchema = new Schema<IProgressionConfig>(
  {
    configKey: { type: String, required: true, unique: true, default: "default" },
    expPerLevel: { type: Number, required: true, default: 100, min: 10 },
    levelGoldPerLevelScale: { type: Number, required: true, default: 0.12, min: 0 },
    levelRewardTiers: {
      type: [
        {
          label: { type: String, required: true },
          minGold: { type: Number, required: true, min: 0 },
          maxGold: { type: Number, required: true, min: 0 },
          probabilityWeight: { type: Number, required: true, min: 0 },
          enabled: { type: Boolean, default: true },
        },
      ],
      default: [],
    },
    levelMilestoneRewards: {
      type: [{ level: { type: Number, required: true, min: 2 }, type: { type: String, enum: ["gold", "card", "avatar"], required: true }, quantity: { type: Number, default: 1, min: 1 }, cardId: { type: String }, avatarId: { type: String }, enabled: { type: Boolean, default: true } }],
      default: [],
    },
    botRanks: {
      type: [
        {
          rankId: { type: String, required: true },
          name: { type: String, required: true },
          requiredLevel: { type: Number, required: true, min: 1 },
          description: { type: String, default: "" },
          difficulties: { type: [String], default: [] },
          botIds: { type: [String], default: [] },
          showcaseBotId: { type: String, default: "" },
          enabled: { type: Boolean, default: true },
        },
      ],
      default: [],
    },
    rarityUnlocks: {
      type: [
        {
          rarity: { type: String, required: true },
          requiredLevel: { type: Number, required: true, min: 1 },
          marketAvailable: { type: Boolean, default: true },
          showcaseCardId: { type: String, default: "" },
          enabled: { type: Boolean, default: true },
        },
      ],
      default: [],
    },
    rarityBasePrices: {
      Common: { type: Number, default: 550, min: 10 },
      Rare: { type: Number, default: 1050, min: 10 },
      Epic: { type: Number, default: 2050, min: 10 },
      Legendary: { type: Number, default: 5050, min: 10 },
    },
    pricingFormula: {
      ovrReference: { type: Number, default: 75, min: 1 },
      ovrExponent: { type: Number, default: 1.6, min: 0 },
      ovrMinMult: { type: Number, default: 0.75, min: 0.1 },
      ovrMaxMult: { type: Number, default: 1.4, min: 0.1 },
      maxStatWeight: { type: Number, default: 0.6, min: 0, max: 1 },
      top2Weight: { type: Number, default: 0.4, min: 0, max: 1 },
      specRatePerPoint: { type: Number, default: 0.012, min: 0 },
      maxSpecPremium: { type: Number, default: 0.3, min: 0 },
      minPrice: { type: Number, default: 10, min: 1 },
    },
    energy: {
      initialEnergy: { type: Number, default: 100, min: 1 },
      maxEnergy: { type: Number, default: 100, min: 1 },
      regenAmount: { type: Number, default: 1, min: 0 },
      regenIntervalMinutes: { type: Number, default: 5, min: 1 },
      regenEnabled: { type: Boolean, default: true },
      offlinePracticeFree: { type: Boolean, default: true },
      energyRateGold: { type: Number, default: 50, min: 1 },
      activityCosts: {
        normal_ai: { type: Number, default: 5, min: 0 },
        intermediate_ai: { type: Number, default: 8, min: 0 },
        advanced_ai: { type: Number, default: 12, min: 0 },
        expert_ai: { type: Number, default: 15, min: 0 },
        story: { type: Number, default: 10, min: 0 },
        major_story: { type: Number, default: 15, min: 0 },
        boss_story: { type: Number, default: 20, min: 0 },
        tournament: { type: Number, default: 15, min: 0 },
        survival: { type: Number, default: 10, min: 0 },
        pvp: { type: Number, default: 5, min: 0 },
        gang: { type: Number, default: 10, min: 0 },
      },
      bundles: {
        type: [
          {
            id: { type: String, required: true },
            energy: { type: Number, required: true, min: 1 },
            goldCost: { type: Number, required: true, min: 1 },
            enabled: { type: Boolean, default: true },
          },
        ],
        default: [],
      },
    },
    cardUpgrades: {
      thresholds: {
        type: [
          {
            accountLevel: { type: Number, required: true, min: 1 },
            maxCardLevel: { type: Number, required: true, min: 1 },
          },
        ],
        default: [],
      },
      baseCost: { type: Number, default: 100, min: 1 },
      costStep: { type: Number, default: 75, min: 0 },
      costOverrides: { type: Map, of: Number, default: () => new Map() },
    },
    scenes: {
      type: [
        {
          sceneId: { type: String, required: true },
          name: { type: String, required: true },
          cardId: { type: String, required: true },
          category: { type: String, enum: ["victory", "defeat", "other"], default: "victory" },
          requiredCardLevel: { type: Number, required: true, min: 1 },
          assetUrl: { type: String, required: true },
          enabled: { type: Boolean, default: true },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

export const ProgressionConfigModel = mongoose.model<IProgressionConfig>(
  "ProgressionConfig",
  progressionConfigSchema
);

export interface IIdempotencyRecord extends Document {
  userId: mongoose.Types.ObjectId;
  actionType: string;
  idempotencyKey: string;
  responseJson?: Record<string, unknown>;
  createdAt: Date;
}

const idempotencyRecordSchema = new Schema<IIdempotencyRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    actionType: { type: String, required: true },
    idempotencyKey: { type: String, required: true },
    responseJson: { type: Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

idempotencyRecordSchema.index(
  { userId: 1, actionType: 1, idempotencyKey: 1 },
  { unique: true }
);

export const IdempotencyRecordModel = mongoose.model<IIdempotencyRecord>(
  "IdempotencyRecord",
  idempotencyRecordSchema
);
