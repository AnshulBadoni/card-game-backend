import mongoose, { Document, Schema } from "mongoose";
import type { Rarity } from "../cards/card.model.js";

export type LimitedReleaseStatus =
  | "scheduled"
  | "active"
  | "paused"
  | "ended"
  | "cancelled";

export interface ILimitedCardRelease extends Document {
  title: string;
  cardId: mongoose.Types.ObjectId;
  editionName: string;
  rarity: Rarity;
  editionArtworkUrl: string;
  totalSupply: number;
  claimedCount: number;
  serialNumbering: boolean;
  releaseAt: Date;
  endAt?: Date | null;
  earlyAccessEnabled: boolean;
  releasePrice: number;
  maxPerPlayer: number;
  tradableInMarketplace: boolean;
  giftable: boolean;
  tradableInAuction: boolean;
  acquisitionMethod: "direct_claim" | "gold_purchase" | "admin_promo";
  status: LimitedReleaseStatus;
  createdBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const limitedCardReleaseSchema = new Schema<ILimitedCardRelease>(
  {
    title: { type: String, required: true, trim: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    editionName: { type: String, required: true, trim: true },
    rarity: {
      type: String,
      enum: ["Common", "Rare", "Epic", "Legendary"],
      required: true,
    },
    editionArtworkUrl: { type: String, default: "" },
    totalSupply: { type: Number, required: true, min: 1 },
    claimedCount: { type: Number, default: 0, min: 0 },
    serialNumbering: { type: Boolean, default: true },
    releaseAt: { type: Date, required: true },
    endAt: { type: Date, default: null },
    earlyAccessEnabled: { type: Boolean, default: false },
    releasePrice: { type: Number, default: 0, min: 0 },
    maxPerPlayer: { type: Number, default: 1, min: 1 },
    tradableInMarketplace: { type: Boolean, default: true },
    giftable: { type: Boolean, default: true },
    tradableInAuction: { type: Boolean, default: true },
    acquisitionMethod: {
      type: String,
      enum: ["direct_claim", "gold_purchase", "admin_promo"],
      default: "gold_purchase",
    },
    status: {
      type: String,
      enum: ["scheduled", "active", "paused", "ended", "cancelled"],
      default: "active",
      index: true,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

export const LimitedCardReleaseModel = mongoose.model<ILimitedCardRelease>(
  "LimitedCardRelease",
  limitedCardReleaseSchema
);
