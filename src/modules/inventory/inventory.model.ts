import mongoose, { Document, Schema } from "mongoose";

export interface IInventoryItem extends Document {
  userId: mongoose.Types.ObjectId;
  cardId: mongoose.Types.ObjectId;
  quantity: number;
  stars: number;
  cardLevel: number;
  unlockedSceneIds: string[];
  upgradeHistory: {
    fromLevel: number;
    toLevel: number;
    goldCost: number;
    shardCost?: number;
    upgradedAt: Date;
  }[];
  acquiredAt: Date;
}

const inventorySchema = new Schema<IInventoryItem>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true },
    quantity: { type: Number, required: true, default: 1, min: 1 },
    stars: { type: Number, required: true, default: 1, min: 1, max: 5 },
    cardLevel: { type: Number, required: true, default: 1, min: 1 },
    unlockedSceneIds: { type: [String], default: [] },
    upgradeHistory: {
      type: [
        {
          fromLevel: { type: Number, required: true },
          toLevel: { type: Number, required: true },
          goldCost: { type: Number, required: true },
          shardCost: { type: Number, default: 0 },
          upgradedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
  },
  { timestamps: { createdAt: "acquiredAt", updatedAt: true } }
);

inventorySchema.index({ userId: 1, cardId: 1 }, { unique: true });

export const InventoryModel = mongoose.model<IInventoryItem>(
  "InventoryItem",
  inventorySchema
);
