import mongoose, { Document, Schema } from "mongoose";

export type TournamentFormat = "bo1" | "bo3" | "bo5";
export type TournamentMode = "quick_duel" | "best_of_five" | "team";
export type TournamentStatus = "registration" | "active" | "completed" | "cancelled";

export interface ITournamentParticipant {
  userId: mongoose.Types.ObjectId;
  username: string;
  rating: number;
  seed: number;
  eliminated: boolean;
  wins: number;
}

export interface ITournamentMatch {
  round: number;
  matchIndex: number;
  player1Id?: mongoose.Types.ObjectId | null;
  player2Id?: mongoose.Types.ObjectId | null;
  player1Name?: string;
  player2Name?: string;
  winnerId?: mongoose.Types.ObjectId | null;
  pvpMatchId?: mongoose.Types.ObjectId | null;
  status: "pending" | "active" | "completed" | "bye";
}

export interface ITournament extends Document {
  title: string;
  description: string;
  format: TournamentFormat;
  mode: TournamentMode;
  status: TournamentStatus;
  maxParticipants: number;
  minLevel: number;
  entryFeeCoins: number;
  prizePoolCoins: number;
  prizePoolShards: number;
  startsAt: Date;
  participants: ITournamentParticipant[];
  bracket: ITournamentMatch[];
  winnerId?: mongoose.Types.ObjectId | null;
  winnerName?: string;
  rewardsDistributed: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const tournamentSchema = new Schema<ITournament>(
  {
    title: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: "", maxlength: 240 },
    format: { type: String, enum: ["bo1", "bo3", "bo5"], default: "bo1" },
    mode: { type: String, enum: ["quick_duel", "best_of_five", "team"], default: "quick_duel" },
    status: {
      type: String,
      enum: ["registration", "active", "completed", "cancelled"],
      default: "registration",
      index: true,
    },
    maxParticipants: { type: Number, enum: [4, 8, 16], default: 8 },
    minLevel: { type: Number, default: 1, min: 1 },
    entryFeeCoins: { type: Number, default: 100, min: 0 },
    prizePoolCoins: { type: Number, default: 1000, min: 0 },
    prizePoolShards: { type: Number, default: 30, min: 0 },
    startsAt: { type: Date, default: () => new Date(Date.now() + 3600_000) },
    participants: [
      {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        username: { type: String, required: true },
        rating: { type: Number, default: 1000 },
        seed: { type: Number, default: 1 },
        eliminated: { type: Boolean, default: false },
        wins: { type: Number, default: 0 },
      },
    ],
    bracket: [
      {
        round: { type: Number, required: true },
        matchIndex: { type: Number, required: true },
        player1Id: { type: Schema.Types.ObjectId, ref: "User", default: null },
        player2Id: { type: Schema.Types.ObjectId, ref: "User", default: null },
        player1Name: { type: String, default: "" },
        player2Name: { type: String, default: "" },
        winnerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
        pvpMatchId: { type: Schema.Types.ObjectId, ref: "PvpMatch", default: null },
        status: {
          type: String,
          enum: ["pending", "active", "completed", "bye"],
          default: "pending",
        },
      },
    ],
    winnerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    winnerName: { type: String, default: "" },
    rewardsDistributed: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const TournamentModel = mongoose.model<ITournament>("Tournament", tournamentSchema);
