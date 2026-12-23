import mongoose, { Document, Schema } from "mongoose";
import { BattleAttribute } from "../bots/bot.model.js";
import type { RoundModifier } from "../../utils/typeBattleMechanics.js";

export type BattleMode =
  | "quick_duel"
  | "best_of_five"
  | "draft"
  | "team"
  | "survival";

export interface IBattleRound {
  roundNumber: number;
  playerCardId: mongoose.Types.ObjectId;
  aiCardId: mongoose.Types.ObjectId;
  attribute: BattleAttribute;
  playerValue: number;
  aiValue: number;
  damage: number;
  destroyedCardName?: string;
  winner: "player" | "ai" | "draw";
  narrative: string;
  botDialogue: string;
  playerType?: string;
  aiType?: string;
  playerAbilityUsed?: string | null;
  aiAbilityUsed?: string | null;
  specialDamage?: number;
  playerSpecialUsed?: string | null;
  aiSpecialUsed?: string | null;
  playerSpecialCrit?: boolean;
  aiSpecialCrit?: boolean;
  typeAdvantage?: "player" | "ai" | "none";
  debuffAppliedTo?: "player" | "ai" | null;
  modifier?: RoundModifier;
  doubleDown?: boolean;
}

export interface IBattle extends Document {
  userId: mongoose.Types.ObjectId;
  mode: BattleMode;
  botId: mongoose.Types.ObjectId;
  storyId?: mongoose.Types.ObjectId;
  seasonId?: mongoose.Types.ObjectId;
  seasonEncounterId?: string;
  seasonProgressAwarded: boolean;
  status: "active" | "completed";
  playerDeckCardIds: mongoose.Types.ObjectId[];
  aiDeckCardIds: mongoose.Types.ObjectId[];
  usedPlayerCardIds: mongoose.Types.ObjectId[];
  usedAiCardIds: mongoose.Types.ObjectId[];
  playerCardHp: Record<string, number>;
  aiCardHp: Record<string, number>;
  playerCooldowns: Record<string, number>;
  aiCooldowns: Record<string, number>;
  playerAbilityCooldowns: Record<string, number>;
  aiAbilityCooldowns: Record<string, number>;
  playerPower: number;
  aiPower: number;
  playerSpecialCooldowns: Record<string, number>;
  aiSpecialCooldowns: Record<string, number>;
  playerStatDisruption: number;
  aiStatDisruption: number;
  playerDebuffUntilRound: number;
  aiDebuffUntilRound: number;
  playerDoubleDownUsed: boolean;
  playerSynergies?: Record<string, unknown>[];
  playerSynergyBonuses?: Record<string, unknown>;
  aiSynergyBonuses?: Record<string, unknown>;
  usedAttributes: BattleAttribute[];
  turnOwner: "player" | "ai";
  pendingAiMove?: {
    aiCardId: string;
    aiCardName: string;
    attribute: BattleAttribute;
    aiValue: number;
  } | null;
  currentRound: number;
  currentRoundModifier: RoundModifier;
  maxRounds: number;
  playerScore: number;
  aiScore: number;
  rounds: IBattleRound[];
  narrativeLog: string[];
  winner?: "player" | "ai" | "draw";
  rewardAwarded: boolean;
  rewardCoins: number;
  rewardExp: number;
  stakeCoins: number;
  stakePayoutCoins: number;
}

const battleSchema = new Schema<IBattle>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    mode: {
      type: String,
      enum: ["quick_duel", "best_of_five", "draft", "team", "survival"],
      required: true,
    },
    botId: { type: Schema.Types.ObjectId, ref: "Bot", required: true },
    storyId: { type: Schema.Types.ObjectId, ref: "Story" },
    seasonId: { type: Schema.Types.ObjectId, ref: "Season", index: true },
    seasonEncounterId: { type: String },
    seasonProgressAwarded: { type: Boolean, default: false },
    status: { type: String, enum: ["active", "completed"], default: "active" },
    playerDeckCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    aiDeckCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    usedPlayerCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    usedAiCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    playerCardHp: { type: Schema.Types.Mixed, default: {} },
    aiCardHp: { type: Schema.Types.Mixed, default: {} },
    playerCooldowns: { type: Schema.Types.Mixed, default: {} },
    aiCooldowns: { type: Schema.Types.Mixed, default: {} },
    playerAbilityCooldowns: { type: Schema.Types.Mixed, default: {} },
    aiAbilityCooldowns: { type: Schema.Types.Mixed, default: {} },
    playerPower: { type: Number, default: 0, min: 0, max: 100 },
    aiPower: { type: Number, default: 0, min: 0, max: 100 },
    playerSpecialCooldowns: { type: Schema.Types.Mixed, default: {} },
    aiSpecialCooldowns: { type: Schema.Types.Mixed, default: {} },
    playerStatDisruption: { type: Number, default: 0, min: 0 },
    aiStatDisruption: { type: Number, default: 0, min: 0 },
    playerDebuffUntilRound: { type: Number, default: 0 },
    aiDebuffUntilRound: { type: Number, default: 0 },
    playerDoubleDownUsed: { type: Boolean, default: false },
    playerSynergies: { type: [Schema.Types.Mixed], default: [] },
    playerSynergyBonuses: { type: Schema.Types.Mixed, default: {} },
    aiSynergyBonuses: { type: Schema.Types.Mixed, default: {} },
    usedAttributes: { type: [String], default: [] },
    turnOwner: { type: String, enum: ["player", "ai"], default: "player" },
    pendingAiMove: { type: Schema.Types.Mixed, default: null },
    currentRound: { type: Number, default: 1 },
    currentRoundModifier: {
      type: String,
      enum: ["normal", "reverse", "double_damage"],
      default: "normal",
    },
    maxRounds: { type: Number, default: 12 },
    playerScore: { type: Number, default: 0 },
    aiScore: { type: Number, default: 0 },
    rounds: [
      {
        roundNumber: Number,
        playerCardId: { type: Schema.Types.ObjectId, ref: "Card" },
        aiCardId: { type: Schema.Types.ObjectId, ref: "Card" },
        attribute: {
          type: String,
          enum: ["face", "ass", "kink", "breasts", "nasty", "pop"],
        },
        playerValue: Number,
        aiValue: Number,
        damage: Number,
        destroyedCardName: String,
        winner: { type: String, enum: ["player", "ai", "draw"] },
        narrative: String,
        botDialogue: String,
        playerType: String,
        aiType: String,
        playerAbilityUsed: String,
        aiAbilityUsed: String,
        specialDamage: Number,
        playerSpecialUsed: String,
        aiSpecialUsed: String,
        playerSpecialCrit: Boolean,
        aiSpecialCrit: Boolean,
        typeAdvantage: String,
        debuffAppliedTo: String,
        modifier: { type: String, enum: ["normal", "reverse", "double_damage"] },
        doubleDown: Boolean,
      },
    ],
    narrativeLog: [String],
    winner: { type: String, enum: ["player", "ai", "draw"] },
    rewardAwarded: { type: Boolean, default: false },
    rewardCoins: { type: Number, default: 0 },
    rewardExp: { type: Number, default: 0 },
    stakeCoins: { type: Number, default: 0, min: 0 },
    stakePayoutCoins: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

export const BattleModel = mongoose.model<IBattle>("Battle", battleSchema);
