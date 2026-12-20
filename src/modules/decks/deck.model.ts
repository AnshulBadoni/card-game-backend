import mongoose, { Document, Schema } from "mongoose";

export type DeckMode = "general" | "quick_duel" | "best_of_five" | "team" | "survival";

export interface IDeck extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  mode: DeckMode;
  cardIds: mongoose.Types.ObjectId[];
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const deckSchema = new Schema<IDeck>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 40 },
    mode: {
      type: String,
      enum: ["general", "quick_duel", "best_of_five", "team", "survival"],
      default: "general",
    },
    cardIds: [{ type: Schema.Types.ObjectId, ref: "Card", required: true }],
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true }
);

deckSchema.index({ userId: 1, isDefault: -1, updatedAt: -1 });

export const DeckModel = mongoose.model<IDeck>("Deck", deckSchema);
