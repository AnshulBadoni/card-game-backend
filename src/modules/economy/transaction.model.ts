import mongoose, { Document, Schema } from "mongoose";

export type EconomyTxType =
  | "initial_grant"
  | "buy"
  | "sell"
  | "battle_reward"
  | "story_reward"
  | "daily_contract_reward"
  | "daily_bonus_reward"
  | "season_reward"
  | "street_siege_reward"
  | "gang_reward"
  | "level_reward"
  | "energy_buy"
  | "energy_spend"
  | "card_upgrade"
  | "pack_buy"
  | "avatar_buy"
  | "exchange_buy"
  | "exchange_sell"
  | "auction_bid"
  | "auction_refund"
  | "auction_sale"
  | "gift_fee";

export interface IEconomyTransaction extends Document {
  userId: mongoose.Types.ObjectId;
  type: EconomyTxType;
  amount: number;
  balanceAfter: number;
  cardName?: string;
  description: string;
  referenceId?: string;
  createdAt: Date;
}

const economyTransactionSchema = new Schema<IEconomyTransaction>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: {
      type: String,
      enum: [
        "initial_grant",
        "buy",
        "sell",
        "battle_reward",
        "story_reward",
        "daily_contract_reward",
        "daily_bonus_reward",
        "season_reward",
        "street_siege_reward",
        "gang_reward",
        "level_reward",
        "energy_buy",
        "energy_spend",
        "card_upgrade",
        "pack_buy",
        "avatar_buy",
        "exchange_buy",
        "exchange_sell",
        "auction_bid",
        "auction_refund",
        "auction_sale",
        "gift_fee",
      ],
      required: true,
    },
    amount: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    cardName: { type: String },
    description: { type: String, required: true },
    referenceId: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const EconomyTransactionModel = mongoose.model<IEconomyTransaction>(
  "EconomyTransaction",
  economyTransactionSchema
);
