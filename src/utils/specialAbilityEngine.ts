export type SpecialAbilityCategory =
  | "power_strike"
  | "critical_strike"
  | "stat_disruption"
  | "comeback"
  | "shield_breaker";

export interface ICardSpecialAbility {
  enabled: boolean;
  name: string;
  description: string;
  category: SpecialAbilityCategory;
  powerRequired: number;
  bonusDamage: number;
  critChancePct?: number;
  critMultiplier?: number;
  statDebuffAmount?: number;
  comebackHpThreshold?: number;
  shieldBypassPct?: number;
  cooldownRounds?: number;
}

export interface ISpecialAbilitiesGlobalConfig {
  enabled: boolean;
  chargeOnWin: number;
  chargeOnLoss: number;
  chargeOnDraw: number;
  chargeOnBigDiffBonus: number;
  bigDiffThreshold: number;
  maxBonusDamage: number;
}

export const DEFAULT_SPECIAL_ABILITIES_CONFIG: ISpecialAbilitiesGlobalConfig = {
  enabled: true,
  chargeOnWin: 35,
  chargeOnLoss: 20,
  chargeOnDraw: 15,
  chargeOnBigDiffBonus: 15,
  bigDiffThreshold: 10,
  maxBonusDamage: 6,
};

export function clampPower(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Computes how much Power (0..100) a player/AI gains after a round.
 */
export function computePowerCharge(
  outcome: "win" | "loss" | "draw",
  statDiff: number,
  cfg: ISpecialAbilitiesGlobalConfig = DEFAULT_SPECIAL_ABILITIES_CONFIG
): number {
  if (!cfg.enabled) return 0;
  let charge =
    outcome === "win"
      ? cfg.chargeOnWin
      : outcome === "loss"
      ? cfg.chargeOnLoss
      : cfg.chargeOnDraw;
  if (outcome === "win" && statDiff >= cfg.bigDiffThreshold) {
    charge += cfg.chargeOnBigDiffBonus;
  }
  return Math.max(0, Math.round(charge));
}

export interface SpecialAbilityExecutionInput {
  ability?: ICardSpecialAbility | null;
  globalCfg?: ISpecialAbilitiesGlobalConfig | null;
  currentPower: number;
  casterHp: number;
  currentRound: number;
  cooldownUntilRound?: number;
  rng?: () => number;
}

export interface SpecialAbilityExecutionResult {
  activated: boolean;
  reason?: string;
  abilityName?: string;
  category?: SpecialAbilityCategory;
  bonusDamage: number;
  isCrit: boolean;
  statDisruption: number;
  shieldBypassPct: number;
  nextCooldownUntilRound: number;
  narrative?: string;
}

/**
 * Server-authoritative special ability resolver.
 * Validates global enablement, card enablement, power threshold, and cooldowns.
 */
export function resolveSpecialAbility(
  input: SpecialAbilityExecutionInput
): SpecialAbilityExecutionResult {
  const globalCfg = input.globalCfg ?? DEFAULT_SPECIAL_ABILITIES_CONFIG;
  if (!globalCfg.enabled) {
    return {
      activated: false,
      reason: "Special abilities are currently disabled.",
      bonusDamage: 0,
      isCrit: false,
      statDisruption: 0,
      shieldBypassPct: 0,
      nextCooldownUntilRound: input.cooldownUntilRound ?? 0,
    };
  }

  const ability = input.ability;
  if (!ability || !ability.enabled || !ability.name?.trim()) {
    return {
      activated: false,
      reason: "This character does not have an active special ability.",
      bonusDamage: 0,
      isCrit: false,
      statDisruption: 0,
      shieldBypassPct: 0,
      nextCooldownUntilRound: input.cooldownUntilRound ?? 0,
    };
  }

  const required = Math.max(50, Math.min(100, ability.powerRequired ?? 100));
  if (input.currentPower < required) {
    return {
      activated: false,
      reason: `Power meter at ${input.currentPower}% (${required}% required).`,
      bonusDamage: 0,
      isCrit: false,
      statDisruption: 0,
      shieldBypassPct: 0,
      nextCooldownUntilRound: input.cooldownUntilRound ?? 0,
    };
  }

  if ((input.cooldownUntilRound ?? 0) > input.currentRound) {
    return {
      activated: false,
      reason: `Ability on cooldown until Round ${input.cooldownUntilRound}.`,
      bonusDamage: 0,
      isCrit: false,
      statDisruption: 0,
      shieldBypassPct: 0,
      nextCooldownUntilRound: input.cooldownUntilRound ?? 0,
    };
  }

  const maxDmg = Math.max(1, globalCfg.maxBonusDamage ?? 6);
  const baseBonus = Math.max(0, Math.min(maxDmg, ability.bonusDamage ?? 2));
  const rng = input.rng ?? Math.random;

  let bonusDamage = baseBonus;
  let isCrit = false;
  let statDisruption = 0;
  let shieldBypassPct = 0;

  switch (ability.category) {
    case "critical_strike": {
      const chance = Math.max(0, Math.min(100, ability.critChancePct ?? 35));
      const mult = Math.max(1, Math.min(3, ability.critMultiplier ?? 1.75));
      if (rng() * 100 < chance) {
        isCrit = true;
        bonusDamage = Math.min(maxDmg, Math.max(1, Math.round(baseBonus * mult)));
      }
      break;
    }
    case "stat_disruption": {
      statDisruption = Math.max(1, Math.min(25, ability.statDebuffAmount ?? 6));
      bonusDamage = Math.min(maxDmg, Math.max(0, baseBonus));
      break;
    }
    case "comeback": {
      const threshold = Math.max(1, Math.min(10, ability.comebackHpThreshold ?? 3));
      if (input.casterHp <= threshold) {
        bonusDamage = Math.min(maxDmg, Math.max(1, baseBonus + 2));
      }
      break;
    }
    case "shield_breaker": {
      shieldBypassPct = Math.max(0, Math.min(100, ability.shieldBypassPct ?? 50));
      break;
    }
    case "power_strike":
    default:
      break;
  }

  const cd = Math.max(0, Math.min(5, ability.cooldownRounds ?? 0));
  const nextCooldownUntilRound = cd > 0 ? input.currentRound + cd : 0;

  const parts: string[] = [`${ability.name} activated!`];
  if (bonusDamage > 0) {
    parts.push(`${isCrit ? "CRITICAL " : ""}+${bonusDamage} Special DMG`);
  }
  if (statDisruption > 0) {
    parts.push(`-${statDisruption} opponent stat`);
  }
  if (shieldBypassPct > 0) {
    parts.push(`${shieldBypassPct}% defense bypass`);
  }

  return {
    activated: true,
    abilityName: ability.name,
    category: ability.category,
    bonusDamage,
    isCrit,
    statDisruption,
    shieldBypassPct,
    nextCooldownUntilRound,
    narrative: parts.join(" · "),
  };
}
