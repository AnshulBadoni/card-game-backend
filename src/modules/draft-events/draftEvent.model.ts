import mongoose, { Document, Schema } from "mongoose";

export interface IDraftEventEntry {
  userId: mongoose.Types.ObjectId;
  username: string;
  draftedCardIds: mongoose.Types.ObjectId[];
  wins: number;
  losses: number;
  active: boolean;
  rewardClaimed: boolean;
}

export interface IDraftEvent extends Document {
  title: string;
  description: string;
  status: "upcoming" | "active" | "ended";
  startsAt: Date;
  endsAt: Date;
  poolCardIds: mongoose.Types.ObjectId[];
  deckSize: number;
  maxWins: number;
  entryFeeCoins: number;
  rewardCoinsPerWin: number;
  grandPrizeShards: number;
  entries: IDraftEventEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const draftEventSchema = new Schema<IDraftEvent>(
  {
    title: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: "", maxlength: 240 },
    status: { type: String, enum: ["upcoming", "active", "ended"], default: "active", index: true },
    startsAt: { type: Date, default: Date.now },
    endsAt: { type: Date, default: () => new Date(Date.now() + 7 * 24 * 3600_000) },
    poolCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    deckSize: { type: Number, default: 5, min: 3, max: 8 },
    maxWins: { type: Number, default: 5, min: 3, max: 12 },
    entryFeeCoins: { type: Number, default: 150, min: 0 },
    rewardCoinsPerWin: { type: Number, default: 120, min: 10 },
    grandPrizeShards: { type: Number, default: 25, min: 0 },
    entries: [
      {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        username: { type: String, required: true },
        draftedCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
        wins: { type: Number, default: 0 },
        losses: { type: Number, default: 0 },
        active: { type: Boolean, default: true },
        rewardClaimed: { type: Boolean, default: false },
      },
    ],
  },
  { timestamps: true }
);

export const DraftEventModel = mongoose.model<IDraftEvent>("DraftEvent", draftEventSchema);
