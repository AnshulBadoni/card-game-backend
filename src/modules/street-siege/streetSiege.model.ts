import mongoose, { Document, Schema } from "mongoose";

export interface IStreetSiegeProgress extends Document {
  userId: mongoose.Types.ObjectId;
  highestLevelUnlocked: number;
  completedLevels: number[];
  highestWaveByLevel: Map<string, number>;
  territoriesOwned: string[];
  totalWins: number;
  totalMatches: number;
  totalEnemiesDefeated: number;
  updatedAt: Date;
}

const streetSiegeProgressSchema = new Schema<IStreetSiegeProgress>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
    highestLevelUnlocked: { type: Number, default: 1, min: 1 },
    completedLevels: { type: [Number], default: [] },
    highestWaveByLevel: { type: Map, of: Number, default: () => new Map() },
    territoriesOwned: { type: [String], default: [] },
    totalWins: { type: Number, default: 0, min: 0 },
    totalMatches: { type: Number, default: 0, min: 0 },
    totalEnemiesDefeated: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

export const StreetSiegeProgressModel = mongoose.model<IStreetSiegeProgress>(
  "StreetSiegeProgress",
  streetSiegeProgressSchema
);

export interface IStreetSiegeMatch extends Document {
  userId: mongoose.Types.ObjectId;
  level: number;
  territoryId: string;
  allowedCardIds: string[];
  status: "in_progress" | "victory" | "defeat";
  rewardClaimed: boolean;
  highestWaveReached: number;
  frontIntegrity: number;
  enemiesDefeated: number;
  rewardCoins: number;
  rewardExp: number;
  startedAt: Date;
  completedAt?: Date;
}

const streetSiegeMatchSchema = new Schema<IStreetSiegeMatch>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    level: { type: Number, required: true, min: 1, max: 3 },
    territoryId: { type: String, required: true },
    allowedCardIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["in_progress", "victory", "defeat"],
      default: "in_progress",
      index: true,
    },
    rewardClaimed: { type: Boolean, default: false },
    highestWaveReached: { type: Number, default: 1, min: 1, max: 10 },
    frontIntegrity: { type: Number, default: 100, min: 0, max: 100 },
    enemiesDefeated: { type: Number, default: 0, min: 0 },
    rewardCoins: { type: Number, default: 0, min: 0 },
    rewardExp: { type: Number, default: 0, min: 0 },
    startedAt: { type: Date, default: Date.now },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

export const StreetSiegeMatchModel = mongoose.model<IStreetSiegeMatch>(
  "StreetSiegeMatch",
  streetSiegeMatchSchema
);
