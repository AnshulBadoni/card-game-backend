import mongoose, { Document, Schema } from "mongoose";

export type BotDifficulty = string;
export type BotKind = "bot" | "villain";
export type BotPersonality = string;
export type BattleAttribute = "face" | "ass" | "kink" | "breasts" | "nasty" | "pop";

export interface IBot extends Document {
  slug?: string;
  kind: BotKind;
  bannerUrl: string;
  bio: string;
  name: string;
  title: string;
  avatarUrl: string;
  difficulty: BotDifficulty;
  rankId?: string;
  personality: BotPersonality;
  preferredAttribute: BattleAttribute;
  deckCardIds: mongoose.Types.ObjectId[];
  rewardCoins: number;
  rewardExp: number;
  maxStakeCoins?: number;
  dialogue: {
    intro: string;
    onWin: string;
    onLose: string;
  };
  winVideoUrl?: string;
  loseVideoUrl?: string;
  active: boolean;
}

const botSchema = new Schema<IBot>(
  {
    slug: { type: String, unique: true, sparse: true },
    kind: { type: String, enum: ["bot", "villain"], default: "bot", index: true },
    bannerUrl: { type: String, default: "" },
    bio: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    avatarUrl: { type: String, default: "" },
    difficulty: { type: String, required: true, trim: true, maxlength: 40, default: "rookie" },
    rankId: { type: String, default: "" },
    personality: {
      type: String,
      default: "balanced",
      trim: true,
    },
    preferredAttribute: {
      type: String,
      enum: ["face", "ass", "kink", "breasts", "nasty", "pop"],
      default: "face",
    },
    deckCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    rewardCoins: { type: Number, default: 75, min: 10 },
    rewardExp: { type: Number, default: 50, min: 10 },
    maxStakeCoins: { type: Number, default: 0, min: 0 },
    dialogue: {
      intro: { type: String, default: "Show me what your deck can do." },
      onWin: { type: String, default: "Better luck next time, challenger." },
      onLose: { type: String, default: "Impressive play. Take your reward." },
    },
    winVideoUrl: { type: String, default: "" },
    loseVideoUrl: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export function formatBot(bot: IBot) {
  return {
    id: bot._id.toString(),
    kind: bot.kind ?? "bot",
    bannerUrl: bot.bannerUrl ?? "",
    bio: bot.bio ?? "",
    name: bot.name,
    title: bot.title,
    avatarUrl: bot.avatarUrl,
    difficulty: bot.difficulty,
    rankId: bot.rankId ?? "",
    personality: bot.personality,
    preferredAttribute: bot.preferredAttribute,
    deckCardIds: bot.deckCardIds.map((id) => id.toString()),
    rewardCoins: bot.rewardCoins,
    rewardExp: bot.rewardExp,
    maxStakeCoins: bot.maxStakeCoins ?? 0,
    dialogue: bot.dialogue,
    winVideoUrl: bot.winVideoUrl ?? "",
    loseVideoUrl: bot.loseVideoUrl ?? "",
  };
}

export const BotModel = mongoose.model<IBot>("Bot", botSchema);
