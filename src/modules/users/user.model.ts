import mongoose, { Document, Schema } from "mongoose";

export interface IUser extends Document {
  username: string;
  email: string;
  passwordHash: string;
  role: "player" | "admin";
  coins: number;
  reservedCoins: number;
  exp: number;
  level: number;
  energy: number;
  energyUpdatedAt: Date;
  levelRewardClaimedUpTo: number;
  gems: number;
  shards: number;
  packPityCounter: number;
  stats: {
    wins: number;
    losses: number;
    battlesPlayed: number;
  };
  rating: number;
  peakRating: number;
  tournamentWins: number;
  profilePublic: boolean;
  pinnedCardIds: mongoose.Types.ObjectId[];
  claimedCollectionGoalIds: string[];
  clubId?: mongoose.Types.ObjectId | null;
  selectedFetish?: string;
  avatarId?: mongoose.Types.ObjectId | null;
  onboardingCompleted: boolean;
  starterCardsGranted: boolean;
  relationshipSlots: { slot: number; cardId?: mongoose.Types.ObjectId | null; role: string }[];
  completedStoryIds: mongoose.Types.ObjectId[];
  dailyStreak: number;
  bestWinStreak: number;
  winStreak: number;
  lastDailyClaimDate: string;
  streakFreezeUsedDate: string;
  wishlistCardIds: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    username: { type: String, required: true, trim: true, minlength: 2, maxlength: 32 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["player", "admin"], default: "player" },
    coins: { type: Number, required: true, default: 100, min: 0 },
    reservedCoins: { type: Number, required: true, default: 0, min: 0 },
    exp: { type: Number, required: true, default: 100, min: 0 },
    level: { type: Number, required: true, default: 1, min: 1 },
    energy: { type: Number, required: true, default: 100, min: 0 },
    energyUpdatedAt: { type: Date, default: Date.now },
    levelRewardClaimedUpTo: { type: Number, required: true, default: 1, min: 1 },
    gems: { type: Number, required: true, default: 10, min: 0 },
    shards: { type: Number, required: true, default: 0, min: 0 },
    packPityCounter: { type: Number, required: true, default: 0, min: 0 },
    stats: {
      wins: { type: Number, default: 0 },
      losses: { type: Number, default: 0 },
      battlesPlayed: { type: Number, default: 0 },
    },
    rating: { type: Number, default: 1000, min: 0, index: true },
    peakRating: { type: Number, default: 1000, min: 0 },
    tournamentWins: { type: Number, default: 0, min: 0, index: true },
    profilePublic: { type: Boolean, default: true },
    pinnedCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    claimedCollectionGoalIds: { type: [String], default: [] },
    clubId: { type: Schema.Types.ObjectId, ref: "Club", default: null, index: true },
    selectedFetish: { type: String, default: "" },
    avatarId: { type: Schema.Types.ObjectId, ref: "Avatar", default: null },
    onboardingCompleted: { type: Boolean, default: false },
    starterCardsGranted: { type: Boolean, default: false },
    relationshipSlots: {
      type: [{
        slot: { type: Number, min: 1, max: 3, required: true },
        cardId: { type: Schema.Types.ObjectId, ref: "Card", default: null },
        role: { type: String, trim: true, maxlength: 40, default: "" },
      }],
      default: [],
    },
    completedStoryIds: [{ type: Schema.Types.ObjectId, ref: "Story" }],
    dailyStreak: { type: Number, default: 0, min: 0 },
    winStreak: { type: Number, default: 0, min: 0 },
    bestWinStreak: { type: Number, default: 0, min: 0 },
    lastDailyClaimDate: { type: String, default: "" },
    streakFreezeUsedDate: { type: String, default: "" },
    wishlistCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
  },
  { timestamps: true }
);

export function computeLevelFromExp(exp: number): { level: number; xpPct: number } {
  const level = Math.max(1, Math.floor(exp / 100));
  const xpPct = exp % 100;
  return { level, xpPct };
}

export function sanitizeUser(user: IUser) {
  const { level, xpPct } = computeLevelFromExp(user.exp);
  return {
    id: user._id.toString(),
    username: user.username,
    email: user.email,
    role: user.role,
    coins: user.coins,
    reservedCoins: user.reservedCoins ?? 0,
    exp: user.exp,
    level,
    xpPct,
    energy: user.energy ?? 100,
    maxEnergy: 100,
    gems: user.gems,
    shards: user.shards ?? 0,
    packPityCounter: user.packPityCounter ?? 0,
    stats: user.stats,
    rating: user.rating ?? 1000,
    peakRating: user.peakRating ?? 1000,
    tournamentWins: user.tournamentWins ?? 0,
    profilePublic: user.profilePublic ?? true,
    pinnedCardIds: (user.pinnedCardIds ?? []).map((id) => id.toString()),
    clubId: user.clubId?.toString() ?? null,
    selectedFetish: user.selectedFetish || "",
    avatarId: user.avatarId?.toString() ?? null,
    onboardingCompleted: user.onboardingCompleted ?? false,
    relationshipSlots: (user.relationshipSlots ?? []).map((item) => ({
      slot: item.slot,
      cardId: item.cardId?.toString() ?? null,
      role: item.role,
    })),
    completedStoryIds: user.completedStoryIds.map((id) => id.toString()),
    dailyStreak: user.dailyStreak ?? 0,
    winStreak: user.winStreak ?? 0,
    bestWinStreak: user.bestWinStreak ?? 0,
    lastDailyClaimDate: user.lastDailyClaimDate ?? "",
    streakFreezeUsedDate: user.streakFreezeUsedDate ?? "",
    wishlistCardIds: (user.wishlistCardIds ?? []).map((id) => id.toString()),
  };
}

export const UserModel = mongoose.model<IUser>("User", userSchema);
