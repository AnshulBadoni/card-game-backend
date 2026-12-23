import mongoose, { Document, Schema } from "mongoose";

export type ListingStatus = "active" | "sold" | "cancelled" | "expired";

export interface IMarketplaceListing extends Document {
  cardInstanceId: mongoose.Types.ObjectId;
  instanceId: string;
  cardId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  sellerUsername: string;
  buyerId?: mongoose.Types.ObjectId | null;
  price: number;
  rarity: string;
  edition: string;
  cardLevel: number;
  stars: number;
  cardType: string;
  status: ListingStatus;
  expiresAt: Date;
  soldAt?: Date | null;
  cancelledAt?: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const marketplaceListingSchema = new Schema<IMarketplaceListing>(
  {
    cardInstanceId: {
      type: Schema.Types.ObjectId,
      ref: "CardInstance",
      required: true,
      index: true,
    },
    instanceId: { type: String, required: true, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sellerUsername: { type: String, required: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    price: { type: Number, required: true, min: 1, index: true },
    rarity: { type: String, required: true, index: true },
    edition: { type: String, default: "Standard", index: true },
    cardLevel: { type: Number, default: 1, min: 1 },
    stars: { type: Number, default: 1, min: 1 },
    cardType: { type: String, default: "UNCLASSIFIED", index: true },
    status: {
      type: String,
      enum: ["active", "sold", "cancelled", "expired"],
      default: "active",
      index: true,
    },
    expiresAt: { type: Date, required: true, index: true },
    soldAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);

marketplaceListingSchema.index({ status: 1, expiresAt: 1 });
marketplaceListingSchema.index({ cardId: 1, status: 1, price: 1 });

export const MarketplaceListingModel = mongoose.model<IMarketplaceListing>(
  "MarketplaceListing",
  marketplaceListingSchema
);
