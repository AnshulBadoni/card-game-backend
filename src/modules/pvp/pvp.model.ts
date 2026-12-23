import mongoose, { Document, Schema } from "mongoose";
import { BattleAttribute } from "../bots/bot.model.js";
import type { RoundModifier } from "../../utils/typeBattleMechanics.js";

export type PvpBattleMode = "quick_duel" | "best_of_five" | "draft" | "team";
export type PvpPlayerRole = "player1" | "player2";
export type PvpTurnPhase = "pick_lead" | "pick_counter";

export interface IPvpRound {
  roundNumber: number;
  player1CardId: mongoose.Types.ObjectId;
  player2CardId: mongoose.Types.ObjectId;
  attribute: BattleAttribute;
  player1Value: number;
  player2Value: number;
  damage: number;
  destroyedCardName?: string;
  winner: "player1" | "player2" | "draw";
  narrative: string;
  player1Type?: string;
  player2Type?: string;
  player1AbilityUsed?: string | null;
  player2AbilityUsed?: string | null;
  specialDamage?: number;
  player1SpecialUsed?: string | null;
  player2SpecialUsed?: string | null;
  player1SpecialCrit?: boolean;
  player2SpecialCrit?: boolean;
  typeAdvantage?: "player1" | "player2" | "none";
  debuffAppliedTo?: "player1" | "player2" | null;
  modifier?: RoundModifier;
  doubleDown?: boolean;
}

export interface IPvpMatch extends Document {
  roomCode?: string;
  isPrivate: boolean;
  mode: PvpBattleMode;
  status: "waiting" | "active" | "completed" | "cancelled";
  player1Id: mongoose.Types.ObjectId;
  player2Id?: mongoose.Types.ObjectId;
  player1Name: string;
  player1AvatarUrl?: string;
  player2Name?: string;
  player2AvatarUrl?: string;
  player1DeckCardIds: mongoose.Types.ObjectId[];
  player2DeckCardIds: mongoose.Types.ObjectId[];
  player1CardHp: Record<string, number>;
  player2CardHp: Record<string, number>;
  player1Cooldowns: Record<string, number>;
  player2Cooldowns: Record<string, number>;
  player1AbilityCooldowns: Record<string, number>;
  player2AbilityCooldowns: Record<string, number>;
  player1Power: number;
  player2Power: number;
  player1SpecialCooldowns: Record<string, number>;
  player2SpecialCooldowns: Record<string, number>;
  player1StatDisruption: number;
  player2StatDisruption: number;
  player1DebuffUntilRound: number;
  player2DebuffUntilRound: number;
  player1DoubleDownUsed: boolean;
  player2DoubleDownUsed: boolean;
  player1Synergies?: Record<string, unknown>[];
  player2Synergies?: Record<string, unknown>[];
  player1SynergyBonuses?: Record<string, unknown>;
  player2SynergyBonuses?: Record<string, unknown>;
  processedMoveKeys?: string[];
  usedAttributes: BattleAttribute[];
  turnOwner: PvpPlayerRole;
  turnPhase: PvpTurnPhase;
  pendingLeadMove?: {
    player: PvpPlayerRole;
    cardId: string;
    attribute: BattleAttribute;
    useAbility: boolean;
    activateSpecial?: boolean;
    doubleDown?: boolean;
  } | null;
  turnDeadline?: Date | null;
  currentRound: number;
  currentRoundModifier: RoundModifier;
  maxRounds: number;
  player1Score: number;
  player2Score: number;
  rounds: IPvpRound[];
  narrativeLog: string[];
  winner?: "player1" | "player2" | "draw";
  forfeitedBy?: PvpPlayerRole;
  rewardAwarded: boolean;
  player1RewardCoins: number;
  player1RewardExp: number;
  player2RewardCoins: number;
  player2RewardExp: number;
  player1RatingDelta?: number;
  player2RatingDelta?: number;
  player1StakeCoins?: number;
  player2StakeCoins?: number;
  player1StakePayout?: number;
  player2StakePayout?: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const pvpMatchSchema = new Schema<IPvpMatch>(
  {
    roomCode: { type: String, uppercase: true, trim: true, unique: true, sparse: true },
    isPrivate: { type: Boolean, default: false, index: true },
    mode: {
      type: String,
      enum: ["quick_duel", "best_of_five", "draft", "team"],
      required: true,
    },
    status: {
      type: String,
      enum: ["waiting", "active", "completed", "cancelled"],
      default: "waiting",
      index: true,
    },
    player1Id: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    player2Id: { type: Schema.Types.ObjectId, ref: "User", index: true },
    player1Name: { type: String, required: true },
    player1AvatarUrl: { type: String, default: "" },
    player2Name: { type: String, default: "" },
    player2AvatarUrl: { type: String, default: "" },
    player1DeckCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    player2DeckCardIds: [{ type: Schema.Types.ObjectId, ref: "Card" }],
    player1CardHp: { type: Schema.Types.Mixed, default: {} },
    player2CardHp: { type: Schema.Types.Mixed, default: {} },
    player1Cooldowns: { type: Schema.Types.Mixed, default: {} },
    player2Cooldowns: { type: Schema.Types.Mixed, default: {} },
    player1AbilityCooldowns: { type: Schema.Types.Mixed, default: {} },
    player2AbilityCooldowns: { type: Schema.Types.Mixed, default: {} },
    player1Power: { type: Number, default: 0, min: 0, max: 100 },
    player2Power: { type: Number, default: 0, min: 0, max: 100 },
    player1SpecialCooldowns: { type: Schema.Types.Mixed, default: {} },
    player2SpecialCooldowns: { type: Schema.Types.Mixed, default: {} },
    player1StatDisruption: { type: Number, default: 0, min: 0 },
    player2StatDisruption: { type: Number, default: 0, min: 0 },
    player1DebuffUntilRound: { type: Number, default: 0 },
    player2DebuffUntilRound: { type: Number, default: 0 },
    player1DoubleDownUsed: { type: Boolean, default: false },
    player2DoubleDownUsed: { type: Boolean, default: false },
    player1Synergies: { type: [Schema.Types.Mixed], default: [] },
    player2Synergies: { type: [Schema.Types.Mixed], default: [] },
    player1SynergyBonuses: { type: Schema.Types.Mixed, default: {} },
    player2SynergyBonuses: { type: Schema.Types.Mixed, default: {} },
    processedMoveKeys: { type: [String], default: [] },
    usedAttributes: { type: [String], default: [] },
    turnOwner: { type: String, enum: ["player1", "player2"], default: "player1" },
    turnPhase: { type: String, enum: ["pick_lead", "pick_counter"], default: "pick_lead" },
    pendingLeadMove: { type: Schema.Types.Mixed, default: null },
    turnDeadline: { type: Date, default: null },
    currentRound: { type: Number, default: 1 },
    currentRoundModifier: {
      type: String,
      enum: ["normal", "reverse", "double_damage"],
      default: "normal",
    },
    maxRounds: { type: Number, default: 12 },
    player1Score: { type: Number, default: 0 },
    player2Score: { type: Number, default: 0 },
    rounds: [
      {
        roundNumber: Number,
        player1CardId: { type: Schema.Types.ObjectId, ref: "Card" },
        player2CardId: { type: Schema.Types.ObjectId, ref: "Card" },
        attribute: {
          type: String,
          enum: ["face", "ass", "kink", "breasts", "nasty", "pop"],
        },
        player1Value: Number,
        player2Value: Number,
        damage: Number,
        destroyedCardName: String,
        winner: { type: String, enum: ["player1", "player2", "draw"] },
        narrative: String,
        player1Type: String,
        player2Type: String,
        player1AbilityUsed: String,
        player2AbilityUsed: String,
        specialDamage: Number,
        player1SpecialUsed: String,
        player2SpecialUsed: String,
        player1SpecialCrit: Boolean,
        player2SpecialCrit: Boolean,
        typeAdvantage: { type: String, enum: ["player1", "player2", "none"] },
        debuffAppliedTo: { type: String, enum: ["player1", "player2", null], default: null },
        modifier: { type: String, enum: ["normal", "reverse", "double_damage"] },
        doubleDown: Boolean,
      },
    ],
    narrativeLog: { type: [String], default: [] },
    winner: { type: String, enum: ["player1", "player2", "draw"] },
    forfeitedBy: { type: String, enum: ["player1", "player2"] },
    rewardAwarded: { type: Boolean, default: false },
    player1RewardCoins: { type: Number, default: 0 },
    player1RewardExp: { type: Number, default: 0 },
    player2RewardCoins: { type: Number, default: 0 },
    player2RewardExp: { type: Number, default: 0 },
    player1RatingDelta: { type: Number, default: 0 },
    player2RatingDelta: { type: Number, default: 0 },
    player1StakeCoins: { type: Number, default: 0, min: 0 },
    player2StakeCoins: { type: Number, default: 0, min: 0 },
    player1StakePayout: { type: Number, default: 0, min: 0 },
    player2StakePayout: { type: Number, default: 0, min: 0 },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);

pvpMatchSchema.index({ status: 1, isPrivate: 1, mode: 1, updatedAt: -1 });

export const PvpMatchModel = mongoose.model<IPvpMatch>("PvpMatch", pvpMatchSchema);
