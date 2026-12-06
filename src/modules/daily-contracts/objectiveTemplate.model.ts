import mongoose, { Document, Schema } from "mongoose";

export const OBJECTIVE_EVENT_TYPES = [
  "BATTLE_COMPLETED",
  "BATTLE_WON",
  "CARD_PLAYED",
  "CARD_PURCHASED",
  "CARD_SOLD",
  "BATTLE_WON_WITHOUT_CARD_LOSS",
  "BATTLE_WON_WITH_RARITY",
  "BATTLE_WON_WITH_COMMON",
  "BATTLE_MODE_WON",
] as const;

export type ObjectiveEventType = (typeof OBJECTIVE_EVENT_TYPES)[number];
export type ContractDifficulty = "easy" | "medium" | "hard";

export interface IObjectiveConditions {
  uniqueCards?: boolean;
  minRarity?: "Rare" | "Epic" | "Legendary";
  exactRarity?: "Common";
  battleMode?: string;
  uniqueModes?: boolean;
}

export interface IObjectiveTemplate extends Document {
  slug?: string;
  title: string;
  description: string;
  type: ObjectiveEventType;
  difficulty: ContractDifficulty;
  target: number;
  reward: {
    gold: number;
    exp: number;
  };
  active: boolean;
  conditions?: IObjectiveConditions;
  createdAt: Date;
  updatedAt: Date;
}

const objectiveTemplateSchema = new Schema<IObjectiveTemplate>(
  {
    slug: { type: String, unique: true, sparse: true, trim: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 300 },
    type: {
      type: String,
      enum: OBJECTIVE_EVENT_TYPES,
      required: true,
    },
    difficulty: {
      type: String,
      enum: ["easy", "medium", "hard"],
      required: true,
      index: true,
    },
    target: { type: Number, required: true, min: 1, max: 100 },
    reward: {
      gold: { type: Number, required: true, min: 0, max: 10000 },
      exp: { type: Number, required: true, min: 0, max: 10000 },
    },
    active: { type: Boolean, default: true, index: true },
    conditions: {
      uniqueCards: { type: Boolean },
      minRarity: { type: String, enum: ["Rare", "Epic", "Legendary"] },
      exactRarity: { type: String, enum: ["Common"] },
      battleMode: { type: String },
      uniqueModes: { type: Boolean },
    },
  },
  { timestamps: true }
);

export const ObjectiveTemplateModel = mongoose.model<IObjectiveTemplate>(
  "ObjectiveTemplate",
  objectiveTemplateSchema
);
