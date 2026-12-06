import mongoose, { Document, Schema } from "mongoose";

export interface IInventoryItem extends Document {
  userId: mongoose.Types.ObjectId;
  cardId: mongoose.Types.ObjectId;
  quantity: number;
  acquiredAt: Date;
}

const inventorySchema = new Schema<IInventoryItem>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true },
    quantity: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: { createdAt: "acquiredAt", updatedAt: true } }
);

inventorySchema.index({ userId: 1, cardId: 1 }, { unique: true });

export const InventoryModel = mongoose.model<IInventoryItem>(
  "InventoryItem",
  inventorySchema
);
