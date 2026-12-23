import { describe, expect, it } from "vitest";
import {
  clampPower,
  computePowerCharge,
  DEFAULT_SPECIAL_ABILITIES_CONFIG,
  resolveSpecialAbility,
} from "../specialAbilityEngine.js";

describe("specialAbilityEngine", () => {
  it("clamps power cleanly between 0 and 100", () => {
    expect(clampPower(-15)).toBe(0);
    expect(clampPower(55.6)).toBe(56);
    expect(clampPower(140)).toBe(100);
  });

  it("computes balanced power charges for win, loss, draw, and big stat diff", () => {
    expect(computePowerCharge("win", 5, DEFAULT_SPECIAL_ABILITIES_CONFIG)).toBe(35);
    expect(computePowerCharge("win", 12, DEFAULT_SPECIAL_ABILITIES_CONFIG)).toBe(50);
    expect(computePowerCharge("loss", 5, DEFAULT_SPECIAL_ABILITIES_CONFIG)).toBe(20);
    expect(computePowerCharge("draw", 0, DEFAULT_SPECIAL_ABILITIES_CONFIG)).toBe(15);
    expect(
      computePowerCharge("win", 12, { ...DEFAULT_SPECIAL_ABILITIES_CONFIG, enabled: false })
    ).toBe(0);
  });

  it("rejects activation when power is below requirement or on cooldown", () => {
    const ability = {
      enabled: true,
      name: "Velvet Finisher",
      description: "Deals +2 bonus damage.",
      category: "power_strike" as const,
      powerRequired: 100,
      bonusDamage: 2,
      cooldownRounds: 2,
    };

    const lowPower = resolveSpecialAbility({
      ability,
      currentPower: 80,
      casterHp: 5,
      currentRound: 2,
    });
    expect(lowPower.activated).toBe(false);

    const onCooldown = resolveSpecialAbility({
      ability,
      currentPower: 100,
      casterHp: 5,
      currentRound: 2,
      cooldownUntilRound: 4,
    });
    expect(onCooldown.activated).toBe(false);
  });

  it("resolves power_strike, critical_strike, stat_disruption, comeback, and shield_breaker", () => {
    const crit = resolveSpecialAbility({
      ability: {
        enabled: true,
        name: "Lucky Strike",
        description: "Crit",
        category: "critical_strike",
        powerRequired: 100,
        bonusDamage: 2,
        critChancePct: 50,
        critMultiplier: 2,
      },
      currentPower: 100,
      casterHp: 5,
      currentRound: 1,
      rng: () => 0.1,
    });
    expect(crit.activated).toBe(true);
    expect(crit.isCrit).toBe(true);
    expect(crit.bonusDamage).toBe(4);

    const disrupt = resolveSpecialAbility({
      ability: {
        enabled: true,
        name: "Mind Game",
        description: "Debuff",
        category: "stat_disruption",
        powerRequired: 100,
        bonusDamage: 1,
        statDebuffAmount: 8,
      },
      currentPower: 100,
      casterHp: 5,
      currentRound: 1,
    });
    expect(disrupt.activated).toBe(true);
    expect(disrupt.statDisruption).toBe(8);

    const comeback = resolveSpecialAbility({
      ability: {
        enabled: true,
        name: "Last Stand",
        description: "Low HP boost",
        category: "comeback",
        powerRequired: 100,
        bonusDamage: 2,
        comebackHpThreshold: 3,
      },
      currentPower: 100,
      casterHp: 2,
      currentRound: 1,
    });
    expect(comeback.activated).toBe(true);
    expect(comeback.bonusDamage).toBe(4);

    const breaker = resolveSpecialAbility({
      ability: {
        enabled: true,
        name: "Guard Crush",
        description: "Bypass",
        category: "shield_breaker",
        powerRequired: 100,
        bonusDamage: 2,
        shieldBypassPct: 60,
      },
      currentPower: 100,
      casterHp: 5,
      currentRound: 1,
    });
    expect(breaker.activated).toBe(true);
    expect(breaker.shieldBypassPct).toBe(60);
  });
});
