import mongoose, { Document, Schema } from "mongoose";
import {
  ContractDifficulty,
  IObjectiveConditions,
  OBJECTIVE_EVENT_TYPES,
  ObjectiveEventType,
} from "./objectiveTemplate.model.js";

export interface IContractAssignment {
  _id: mongoose.Types.ObjectId;
  templateId: mongoose.Types.ObjectId;
  type: ObjectiveEventType;
  difficulty: ContractDifficulty;
  title: string;
  description: string;
  target: number;
  progress: number;
  reward: {
    gold: number;
    exp: number;
  };
  conditions?: IObjectiveConditions;
  completed: boolean;
  claimed: boolean;
  completedAt: Date | null;
  claimedAt: Date | null;
  metadata: {
    trackedCardIds: string[];
    trackedModes: string[];
  };
}

export interface IPlayerDailyContract extends Document {
  userId: mongoose.Types.ObjectId;
  date: string;
  contracts: IContractAssignment[];
  dailyBonus: {
    reward: {
      gold: number;
      exp: number;
    };
    unlocked: boolean;
    claimed: boolean;
    claimedAt: Date | null;
  };
  processedEventKeys: string[];
  createdAt: Date;
  updatedAt: Date;
}

const contractAssignmentSchema = new Schema<IContractAssignment>(
  {
    templateId: {
      type: Schema.Types.ObjectId,
      ref: "ObjectiveTemplate",
      required: true,
    },
    type: {
      type: String,
      enum: OBJECTIVE_EVENT_TYPES,
      required: true,
    },
    difficulty: {
      type: String,
      enum: ["easy", "medium", "hard"],
      required: true,
    },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    target: { type: Number, required: true, min: 1 },
    progress: { type: Number, default: 0, min: 0 },
    reward: {
      gold: { type: Number, required: true, min: 0 },
      exp: { type: Number, required: true, min: 0 },
    },
    conditions: {
      uniqueCards: { type: Boolean },
      minRarity: { type: String, enum: ["Rare", "Epic", "Legendary"] },
      exactRarity: { type: String, enum: ["Common"] },
      battleMode: { type: String },
      uniqueModes: { type: Boolean },
    },
    completed: { type: Boolean, default: false },
    claimed: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },
    claimedAt: { type: Date, default: null },
    metadata: {
      trackedCardIds: { type: [String], default: [] },
      trackedModes: { type: [String], default: [] },
    },
  },
  { _id: true }
);

const playerDailyContractSchema = new Schema<IPlayerDailyContract>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    contracts: {
      type: [contractAssignmentSchema],
      default: [],
    },
    dailyBonus: {
      reward: {
        gold: { type: Number, required: true, min: 0 },
        exp: { type: Number, required: true, min: 0 },
      },
      unlocked: { type: Boolean, default: false },
      claimed: { type: Boolean, default: false },
      claimedAt: { type: Date, default: null },
    },
    processedEventKeys: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true }
);

playerDailyContractSchema.index({ userId: 1, date: 1 }, { unique: true });
playerDailyContractSchema.index({ userId: 1, createdAt: -1 });

export const PlayerDailyContractModel = mongoose.model<IPlayerDailyContract>(
  "PlayerDailyContract",
  playerDailyContractSchema
);
