import mongoose, { Document, Schema } from "mongoose";

export type AuctionStatus = "active" | "completed" | "unsold" | "cancelled";

export interface ICardAuction extends Document {
  cardInstanceId: mongoose.Types.ObjectId;
  instanceId: string;
  cardId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  sellerUsername: string;
  startingBid: number;
  reservePrice?: number | null;
  buyNowPrice?: number | null;
  minBidIncrement: number;
  currentBid: number;
  highestBidderId?: mongoose.Types.ObjectId | null;
  highestBidderUsername?: string;
  bidCount: number;
  uniqueBidderIds: mongoose.Types.ObjectId[];
  listingFeePaid: number;
  rarity: string;
  edition: string;
  cardLevel: number;
  stars: number;
  status: AuctionStatus;
  endsAt: Date;
  endedAt?: Date | null;
  winnerId?: mongoose.Types.ObjectId | null;
  finalPrice?: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const cardAuctionSchema = new Schema<ICardAuction>(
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
    startingBid: { type: Number, required: true, min: 1 },
    reservePrice: { type: Number, default: null },
    buyNowPrice: { type: Number, default: null },
    minBidIncrement: { type: Number, default: 10, min: 1 },
    currentBid: { type: Number, default: 0, min: 0 },
    highestBidderId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    highestBidderUsername: { type: String, default: "" },
    bidCount: { type: Number, default: 0, min: 0 },
    uniqueBidderIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    listingFeePaid: { type: Number, default: 0, min: 0 },
    rarity: { type: String, required: true },
    edition: { type: String, default: "Standard" },
    cardLevel: { type: Number, default: 1 },
    stars: { type: Number, default: 1 },
    status: {
      type: String,
      enum: ["active", "completed", "unsold", "cancelled"],
      default: "active",
      index: true,
    },
    endsAt: { type: Date, required: true, index: true },
    endedAt: { type: Date, default: null },
    winnerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    finalPrice: { type: Number, default: null },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);

cardAuctionSchema.index({ status: 1, endsAt: 1 });

export const CardAuctionModel = mongoose.model<ICardAuction>(
  "CardAuction",
  cardAuctionSchema
);

export interface IAuctionBid extends Document {
  auctionId: mongoose.Types.ObjectId;
  bidderId: mongoose.Types.ObjectId;
  bidderUsername: string;
  amount: number;
  isBuyNow: boolean;
  createdAt: Date;
}

const auctionBidSchema = new Schema<IAuctionBid>(
  {
    auctionId: {
      type: Schema.Types.ObjectId,
      ref: "CardAuction",
      required: true,
      index: true,
    },
    bidderId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    bidderUsername: { type: String, required: true },
    amount: { type: Number, required: true, min: 1 },
    isBuyNow: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auctionBidSchema.index({ auctionId: 1, createdAt: -1 });

export const AuctionBidModel = mongoose.model<IAuctionBid>(
  "AuctionBid",
  auctionBidSchema
);
