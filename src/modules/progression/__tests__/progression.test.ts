import { describe, expect, it } from "vitest";
import {
  calculateEnergyRegen,
  computeLevelWithConfig,
  DEFAULT_PROGRESSION_CONFIG,
  getBotRequiredRank,
  getCardUpgradeCost,
  getMaxCardLevelForAccount,
  getRarityRequiredLevel,
  rollWeightedLevelGold,
} from "../progression.service";

describe("Account Level Progression & Weighted Gold Rewards", () => {
  it("computes unlimited levels at 100 EXP per level", () => {
    expect(computeLevelWithConfig(0, 100)).toEqual({ level: 1, xpPct: 0, expPerLevel: 100 });
    expect(computeLevelWithConfig(150, 100)).toEqual({ level: 1, xpPct: 50, expPerLevel: 100 });
    expect(computeLevelWithConfig(500, 100)).toEqual({ level: 5, xpPct: 0, expPerLevel: 100 });
    expect(computeLevelWithConfig(10000, 100)).toEqual({ level: 100, xpPct: 0, expPerLevel: 100 });
    expect(computeLevelWithConfig(25050, 100)).toEqual({ level: 250, xpPct: 50, expPerLevel: 100 });
  });

  it("rolls weighted Gold rewards and scales progressively with level", () => {
    const lowRoll = rollWeightedLevelGold(
      2,
      DEFAULT_PROGRESSION_CONFIG.levelRewardTiers,
      0.12,
      () => 0.1
    );
    const highRoll = rollWeightedLevelGold(
      2,
      DEFAULT_PROGRESSION_CONFIG.levelRewardTiers,
      0.12,
      () => 0.99
    );
    expect(lowRoll.tierLabel).toBe("Low");
    expect(highRoll.tierLabel).toBe("Very High");
    expect(highRoll.gold).toBeGreaterThan(lowRoll.gold);

    const lvl20Low = rollWeightedLevelGold(
      20,
      DEFAULT_PROGRESSION_CONFIG.levelRewardTiers,
      0.12,
      () => 0.1
    );
    expect(lvl20Low.gold).toBeGreaterThan(lowRoll.gold);
  });
});

describe("Account Energy Regeneration", () => {
  it("regenerates 1 energy per 5 minutes offline, preserves partial progress, and caps at 100", () => {
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    const t12m = new Date("2026-01-01T00:12:00.000Z"); // 2 full intervals + 2m partial
    const regen = calculateEnergyRegen({
      currentEnergy: 50,
      energyUpdatedAt: t0,
      now: t12m,
      maxEnergy: 100,
      regenAmount: 1,
      regenIntervalMinutes: 5,
      regenEnabled: true,
    });
    expect(regen.energy).toBe(52);
    // Partial 2m preserved: energyUpdatedAt advanced by 10m, leaving 3m (180s) to next regen
    expect(regen.energyUpdatedAt.toISOString()).toBe("2026-01-01T00:10:00.000Z");
    expect(regen.nextRegenInSeconds).toBe(180);

    // Offline 10 hours caps cleanly at maxEnergy (100)
    const t10h = new Date("2026-01-01T10:00:00.000Z");
    const capped = calculateEnergyRegen({
      currentEnergy: 50,
      energyUpdatedAt: t0,
      now: t10h,
      maxEnergy: 100,
      regenAmount: 1,
      regenIntervalMinutes: 5,
      regenEnabled: true,
    });
    expect(capped.energy).toBe(100);
    expect(capped.nextRegenInSeconds).toBe(0);
  });
});

describe("Bot Rank & Market Rarity Unlocks", () => {
  it("enforces bot rank level gates and market rarity unlock gates", () => {
    expect(
      getBotRequiredRank({ difficulty: "rookie" }, DEFAULT_PROGRESSION_CONFIG.botRanks).requiredLevel
    ).toBe(1);
    expect(
      getBotRequiredRank({ difficulty: "pro" }, DEFAULT_PROGRESSION_CONFIG.botRanks).requiredLevel
    ).toBe(5);
    expect(
      getBotRequiredRank({ difficulty: "boss" }, DEFAULT_PROGRESSION_CONFIG.botRanks).requiredLevel
    ).toBe(100);

    expect(
      getRarityRequiredLevel("Common", DEFAULT_PROGRESSION_CONFIG.rarityUnlocks).requiredLevel
    ).toBe(1);
    expect(
      getRarityRequiredLevel("Rare", DEFAULT_PROGRESSION_CONFIG.rarityUnlocks).requiredLevel
    ).toBe(5);
    expect(
      getRarityRequiredLevel("Epic", DEFAULT_PROGRESSION_CONFIG.rarityUnlocks).requiredLevel
    ).toBe(15);
    expect(
      getRarityRequiredLevel("Legendary", DEFAULT_PROGRESSION_CONFIG.rarityUnlocks).requiredLevel
    ).toBe(30);
  });
});

describe("Card Upgrade Thresholds & Progressive Costs", () => {
  it("enforces account-level card caps and progressive/overridden costs", () => {
    const thresholds = DEFAULT_PROGRESSION_CONFIG.cardUpgrades.thresholds;
    expect(getMaxCardLevelForAccount(1, thresholds)).toBe(1);
    expect(getMaxCardLevelForAccount(10, thresholds)).toBe(5);
    expect(getMaxCardLevelForAccount(20, thresholds)).toBe(10);
    expect(getMaxCardLevelForAccount(30, thresholds)).toBe(15);
    expect(getMaxCardLevelForAccount(50, thresholds)).toBe(20);
    expect(getMaxCardLevelForAccount(100, thresholds)).toBe(25);

    const cfg = {
      baseCost: 100,
      costStep: 75,
      costOverrides: new Map([["4", 500]]),
    };
    expect(getCardUpgradeCost(2, cfg)).toBe(100);
    expect(getCardUpgradeCost(3, cfg)).toBe(175);
    expect(getCardUpgradeCost(4, cfg)).toBe(500);
  });
});
