export interface StakeTier {
  amount: number;
  payout: number;
  minLevel: number;
  label: string;
}

export const STAKE_TIERS: StakeTier[] = [
  { amount: 0, payout: 0, minLevel: 1, label: "Free" },
  { amount: 100, payout: 150, minLevel: 1, label: "100G → 150G" },
  { amount: 200, payout: 250, minLevel: 3, label: "200G → 250G" },
  { amount: 500, payout: 700, minLevel: 6, label: "500G → 700G" },
  { amount: 1000, payout: 1500, minLevel: 10, label: "1000G → 1500G" },
  { amount: 2500, payout: 3750, minLevel: 15, label: "2500G → 3750G" },
];

export function getBotMaxStakeCoins(bot?: { difficulty?: string; maxStakeCoins?: number } | null): number {
  if (!bot) return 200;
  if (bot.maxStakeCoins && bot.maxStakeCoins > 0) return bot.maxStakeCoins;
  const diff = String(bot.difficulty ?? "rookie").toLowerCase();
  if (["boss", "elite", "master", "legendary"].includes(diff)) return 2500;
  if (["pro", "advanced", "expert", "professional", "super-expert"].includes(diff)) return 1000;
  if (["intermediate", "amateur", "semi-pro"].includes(diff)) return 500;
  return 200;
}

export function resolveStakeTier(
  amount: number | undefined,
  playerLevel: number,
  botMaxStake?: number
): StakeTier {
  const target = Math.max(0, Number(amount ?? 0));
  const tier = STAKE_TIERS.find((t) => t.amount === target);
  if (!tier) {
    throw new Error(`Invalid stake amount: ${target}.`);
  }
  if (playerLevel < tier.minLevel) {
    throw new Error(`Stake of ${tier.amount}G unlocks at Account Level ${tier.minLevel}.`);
  }
  if (typeof botMaxStake === "number" && tier.amount > botMaxStake) {
    throw new Error(
      `This opponent only accepts stakes up to ${botMaxStake}G. Challenge a higher-tier bot for ${tier.amount}G.`
    );
  }
  return tier;
}
