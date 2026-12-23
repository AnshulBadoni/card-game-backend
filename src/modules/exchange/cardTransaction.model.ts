import mongoose, { Document, Schema } from "mongoose";

export type CardTxType =
  | "market_sale"
  | "auction_sale"
  | "gift"
  | "limited_release_claim"
  | "admin_grant"
  | "admin_revoke"
  | "admin_reversal";

export interface ICardTransaction extends Document {
  txId: string;
  cardInstanceId: mongoose.Types.ObjectId;
  instanceId: string;
  cardId: mongoose.Types.ObjectId;
  edition: string;
  txType: CardTxType;
  sellerId?: mongoose.Types.ObjectId | null;
  sellerUsername?: string;
  buyerId?: mongoose.Types.ObjectId | null;
  buyerUsername?: string;
  previousOwnerId?: mongoose.Types.ObjectId | null;
  newOwnerId?: mongoose.Types.ObjectId | null;
  goldAmount: number;
  marketplaceFee: number;
  netSellerAmount: number;
  countsTowardMarketPrice: boolean;
  flaggedSuspicious: boolean;
  suspiciousReason?: string;
  giftMessage?: string;
  referenceId?: string;
  reversedAt?: Date | null;
  createdAt: Date;
}

const cardTransactionSchema = new Schema<ICardTransaction>(
  {
    txId: { type: String, required: true, unique: true, index: true },
    cardInstanceId: {
      type: Schema.Types.ObjectId,
      ref: "CardInstance",
      required: true,
      index: true,
    },
    instanceId: { type: String, required: true, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    edition: { type: String, default: "Standard", index: true },
    txType: {
      type: String,
      enum: [
        "market_sale",
        "auction_sale",
        "gift",
        "limited_release_claim",
        "admin_grant",
        "admin_revoke",
        "admin_reversal",
      ],
      required: true,
      index: true,
    },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    sellerUsername: { type: String, default: "" },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    buyerUsername: { type: String, default: "" },
    previousOwnerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    newOwnerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    goldAmount: { type: Number, default: 0, min: 0 },
    marketplaceFee: { type: Number, default: 0, min: 0 },
    netSellerAmount: { type: Number, default: 0, min: 0 },
    countsTowardMarketPrice: { type: Boolean, default: false, index: true },
    flaggedSuspicious: { type: Boolean, default: false, index: true },
    suspiciousReason: { type: String, default: "" },
    giftMessage: { type: String, default: "" },
    referenceId: { type: String, default: "" },
    reversedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

cardTransactionSchema.index({ cardId: 1, countsTowardMarketPrice: 1, createdAt: -1 });

export const CardTransactionModel = mongoose.model<ICardTransaction>(
  "CardTransaction",
  cardTransactionSchema
);

export interface ICardMarketSnapshot extends Document {
  cardId: mongoose.Types.ObjectId;
  bucketDate: string; // YYYY-MM-DD (UTC)
  avgPrice: number;
  minPrice: number;
  maxPrice: number;
  lastPrice: number;
  salesCount: number;
  volume: number;
}

const cardMarketSnapshotSchema = new Schema<ICardMarketSnapshot>(
  {
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    bucketDate: { type: String, required: true, index: true },
    avgPrice: { type: Number, required: true, min: 0 },
    minPrice: { type: Number, required: true, min: 0 },
    maxPrice: { type: Number, required: true, min: 0 },
    lastPrice: { type: Number, required: true, min: 0 },
    salesCount: { type: Number, required: true, min: 0 },
    volume: { type: Number, required: true, min: 0 },
  },
  { timestamps: true }
);

cardMarketSnapshotSchema.index({ cardId: 1, bucketDate: 1 }, { unique: true });

export const CardMarketSnapshotModel = mongoose.model<ICardMarketSnapshot>(
  "CardMarketSnapshot",
  cardMarketSnapshotSchema
);
