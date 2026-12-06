import mongoose, { Document, Schema } from "mongoose";
import type { Rarity } from "../cards/card.model.js";

export type PackTier = "Common" | "Rare" | "Epic" | "Legendary";
export interface ICardPack extends Document {
  name: string;
  tier: PackTier;
  description: string;
  imageUrl: string;
  price: number;
  active: boolean;
  cardPoolIds: mongoose.Types.ObjectId[];
}
const packSchema = new Schema<ICardPack>({
  name: { type: String, required: true, trim: true },
  tier: { type: String, enum: ["Common", "Rare", "Epic", "Legendary"], required: true },
  description: { type: String, default: "" },
  imageUrl: { type: String, default: "" },
  price: { type: Number, min: 0, required: true },
  active: { type: Boolean, default: true },
  cardPoolIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
}, { timestamps: true });
export const CardPackModel = mongoose.model<ICardPack>("CardPack", packSchema);

export interface IPackInventory extends Document {
  userId: mongoose.Types.ObjectId;
  packId: mongoose.Types.ObjectId;
  quantity: number;
}
const packInventorySchema = new Schema<IPackInventory>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  packId: { type: Schema.Types.ObjectId, ref: "CardPack", required: true },
  quantity: { type: Number, min: 0, default: 0 },
}, { timestamps: true });
packInventorySchema.index({ userId: 1, packId: 1 }, { unique: true });
export const PackInventoryModel = mongoose.model<IPackInventory>("PackInventory", packInventorySchema);

export function packRarities(tier: PackTier): { random: Rarity; guaranteed: Rarity } {
  if (tier === "Legendary") return { random: "Epic", guaranteed: "Legendary" };
  if (tier === "Epic") return { random: "Rare", guaranteed: "Epic" };
  if (tier === "Rare") return { random: "Common", guaranteed: "Rare" };
  return { random: "Common", guaranteed: "Common" };
}

export async function ensureDefaultPacks(): Promise<void> {
  const defaults: { name: string; tier: PackTier; description: string; price: number }[] = [
    { name: "Common Pack", tier: "Common", description: "Four Common cards.", price: 100 },
    { name: "Rare Pack", tier: "Rare", description: "Three Common cards and one guaranteed Rare card.", price: 250 },
    { name: "Epic Pack", tier: "Epic", description: "Three Rare cards and one guaranteed Epic card.", price: 500 },
    { name: "Legendary Pack", tier: "Legendary", description: "Three Epic cards and one guaranteed Legendary card.", price: 1000 },
  ];
  for (const item of defaults) {
    const exists = await CardPackModel.exists({ tier: item.tier });
    if (!exists) await CardPackModel.create({ ...item, imageUrl: "", active: true, cardPoolIds: [] });
  }
}
