import mongoose, { Document, Schema } from "mongoose";

export interface IEconomyConfig extends Document {
  configKey: string;
  marketplaceEnabled: boolean;
  minListingPrice: number;
  maxListingPrice: number;
  marketplaceFeePct: number;
  minListingDurationHours: number;
  maxListingDurationHours: number;
  maxActiveListingsPerUser: number;

  auctionsEnabled: boolean;
  auctionFeePct: number;
  auctionListingFee: number;
  minBidIncrement: number;
  maxAuctionDurationHours: number;
  antiSnipingWindowSeconds: number;
  antiSnipingExtendSeconds: number;

  giftingEnabled: boolean;
  giftFeeCoins: number;
  maxGiftsPerDay: number;

  tradingCooldownMinutes: number;
  minAccountLevelToTrade: number;
  minAccountAgeHoursToTrade: number;
  marketPriceWindowDays: number;

  disabledCardIds: string[];
  disabledEditions: string[];
  suspendedUserIds: string[];
  updatedAt: Date;
}

const economyConfigSchema = new Schema<IEconomyConfig>(
  {
    configKey: { type: String, required: true, unique: true, default: "default" },
    marketplaceEnabled: { type: Boolean, default: true },
    minListingPrice: { type: Number, default: 25, min: 1 },
    maxListingPrice: { type: Number, default: 1000000, min: 1 },
    marketplaceFeePct: { type: Number, default: 5, min: 0, max: 50 },
    minListingDurationHours: { type: Number, default: 1, min: 1 },
    maxListingDurationHours: { type: Number, default: 168, min: 1 },
    maxActiveListingsPerUser: { type: Number, default: 20, min: 1, max: 200 },

    auctionsEnabled: { type: Boolean, default: true },
    auctionFeePct: { type: Number, default: 5, min: 0, max: 50 },
    auctionListingFee: { type: Number, default: 10, min: 0 },
    minBidIncrement: { type: Number, default: 10, min: 1 },
    maxAuctionDurationHours: { type: Number, default: 168, min: 1 },
    antiSnipingWindowSeconds: { type: Number, default: 60, min: 0, max: 600 },
    antiSnipingExtendSeconds: { type: Number, default: 60, min: 0, max: 600 },

    giftingEnabled: { type: Boolean, default: true },
    giftFeeCoins: { type: Number, default: 0, min: 0 },
    maxGiftsPerDay: { type: Number, default: 10, min: 1, max: 100 },

    tradingCooldownMinutes: { type: Number, default: 0, min: 0 },
    minAccountLevelToTrade: { type: Number, default: 1, min: 1 },
    minAccountAgeHoursToTrade: { type: Number, default: 0, min: 0 },
    marketPriceWindowDays: { type: Number, default: 30, min: 1, max: 365 },

    disabledCardIds: { type: [String], default: [] },
    disabledEditions: { type: [String], default: [] },
    suspendedUserIds: { type: [String], default: [] },
  },
  { timestamps: true }
);

export const EconomyConfigModel = mongoose.model<IEconomyConfig>(
  "EconomyConfig",
  economyConfigSchema
);

export async function getEconomyConfig(
  session?: mongoose.ClientSession | null
): Promise<IEconomyConfig> {
  let cfg = await EconomyConfigModel.findOne({ configKey: "default" }).session(
    session ?? null
  );
  if (!cfg) {
    cfg = await EconomyConfigModel.create([{ configKey: "default" }], {
      session: session ?? undefined,
    }).then((docs) => docs[0]);
  }
  return cfg!;
}
