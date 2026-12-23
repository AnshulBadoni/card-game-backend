import mongoose, { Document, Schema } from "mongoose";
import type { Rarity } from "../cards/card.model.js";

export type CardAcquisitionSource =
  | "pack"
  | "market_npc"
  | "player_market"
  | "auction"
  | "gift"
  | "admin_grant"
  | "limited_release"
  | "starter"
  | "reward"
  | "migration";

export type CardInstanceStatus = "owned" | "listed" | "in_auction" | "frozen";

export interface ICardInstance extends Document {
  instanceId: string;
  cardId: mongoose.Types.ObjectId;
  ownerId: mongoose.Types.ObjectId;
  rarity: Rarity;
  edition: string;
  releaseId?: mongoose.Types.ObjectId | null;
  serialNumber?: number | null;
  maxSupply?: number | null;
  editionArtworkUrl?: string;
  cardLevel: number;
  stars: number;
  acquisitionSource: CardAcquisitionSource;
  acquisitionCost: number;
  acquiredAt: Date;
  tradable: boolean;
  tradableInMarketplace: boolean;
  tradableInAuction: boolean;
  giftable: boolean;
  status: CardInstanceStatus;
  listingId?: mongoose.Types.ObjectId | null;
  auctionId?: mongoose.Types.ObjectId | null;
  frozenReason?: string;
  lastTradedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const cardInstanceSchema = new Schema<ICardInstance>(
  {
    instanceId: { type: String, required: true, unique: true, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    rarity: {
      type: String,
      enum: ["Common", "Rare", "Epic", "Legendary"],
      required: true,
    },
    edition: { type: String, default: "Standard", trim: true, index: true },
    releaseId: { type: Schema.Types.ObjectId, ref: "LimitedCardRelease", default: null, index: true },
    serialNumber: { type: Number, default: null },
    maxSupply: { type: Number, default: null },
    editionArtworkUrl: { type: String, default: "" },
    cardLevel: { type: Number, default: 1, min: 1 },
    stars: { type: Number, default: 1, min: 1, max: 5 },
    acquisitionSource: {
      type: String,
      enum: [
        "pack",
        "market_npc",
        "player_market",
        "auction",
        "gift",
        "admin_grant",
        "limited_release",
        "starter",
        "reward",
        "migration",
      ],
      default: "migration",
    },
    acquisitionCost: { type: Number, default: 0, min: 0 },
    acquiredAt: { type: Date, default: Date.now },
    tradable: { type: Boolean, default: true },
    tradableInMarketplace: { type: Boolean, default: true },
    tradableInAuction: { type: Boolean, default: true },
    giftable: { type: Boolean, default: true },
    status: {
      type: String,
      enum: ["owned", "listed", "in_auction", "frozen"],
      default: "owned",
      index: true,
    },
    listingId: { type: Schema.Types.ObjectId, ref: "MarketplaceListing", default: null },
    auctionId: { type: Schema.Types.ObjectId, ref: "CardAuction", default: null },
    frozenReason: { type: String, default: "" },
    lastTradedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

cardInstanceSchema.index({ ownerId: 1, cardId: 1, status: 1 });
cardInstanceSchema.index(
  { releaseId: 1, serialNumber: 1 },
  { unique: true, partialFilterExpression: { releaseId: { $ne: null }, serialNumber: { $ne: null } } }
);

export const CardInstanceModel = mongoose.model<ICardInstance>(
  "CardInstance",
  cardInstanceSchema
);

interface ISequenceCounter extends Document {
  key: string;
  seq: number;
}

const sequenceCounterSchema = new Schema<ISequenceCounter>({
  key: { type: String, required: true, unique: true },
  seq: { type: Number, required: true, default: 10000 },
});

const SequenceCounterModel = mongoose.model<ISequenceCounter>(
  "SequenceCounter",
  sequenceCounterSchema
);

export async function allocateNextInstanceId(
  session?: mongoose.ClientSession | null
): Promise<string> {
  const doc = await SequenceCounterModel.findOneAndUpdate(
    { key: "card_instance_id" },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true, session: session ?? undefined }
  );
  return `CARD-${doc.seq}`;
}
