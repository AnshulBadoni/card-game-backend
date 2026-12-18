import type { CardType, RegularCardType } from "./typeClassifier.js";

export type RoundModifier = "normal" | "reverse" | "double_damage";

export function rollNextRoundModifier(nextRound: number): RoundModifier {
  if (nextRound <= 1) return "normal";
  const r = Math.random();
  if (r < 0.25) return "reverse";
  if (r < 0.4) return "double_damage";
  return "normal";
}

export function getWinStreakMultiplier(streak: number): {
  coinMultiplier: number;
  bonusShards: number;
} {
  if (streak >= 7) return { coinMultiplier: 2, bonusShards: 3 };
  if (streak >= 5) return { coinMultiplier: 1.5, bonusShards: 2 };
  if (streak >= 3) return { coinMultiplier: 1.25, bonusShards: 1 };
  return { coinMultiplier: 1, bonusShards: 0 };
}

/**
 * Regular 3-way type counter cycle:
 * - MILF (Defensive) counters SLUT (Offensive)
 * - SLUT (Offensive) counters BRAT (Disruptor)
 * - BRAT (Disruptor) counters MILF (Defensive)
 * CUMSLUT and UNCLASSIFIED are outside the regular counter cycle.
 */
export const REGULAR_TYPE_COUNTERS: Record<RegularCardType, RegularCardType> = {
  MILF: "SLUT",
  SLUT: "BRAT",
  BRAT: "MILF",
};

export const TYPE_ABILITY_CONFIG = {
  advantageStatBonus: 1,
  milfDamageReductionPct: 0.25,
  typeAdvantageDebuffPct: 0.15,
  typeAdvantageDebuffRounds: 4,
  bratBacktalkBonus: 1,
  slutOverdrivePct: 0.1,
  abilityCooldownRounds: 2,
} as const;

export function isRegularType(t?: CardType | string | null): t is RegularCardType {
  return t === "MILF" || t === "BRAT" || t === "SLUT";
}

export function hasTypeAdvantage(
  attackerType?: CardType | string | null,
  defenderType?: CardType | string | null
): boolean {
  if (!isRegularType(attackerType) || !isRegularType(defenderType)) {
    return false;
  }
  return REGULAR_TYPE_COUNTERS[attackerType] === defenderType;
}

export interface TypeClashInput {
  playerType: CardType;
  aiType: CardType;
  playerBaseStat: number;
  aiBaseStat: number;
  playerDebuffedPct?: number; // e.g. 0.15 if debuffed
  aiDebuffedPct?: number;
  playerUseAbility?: boolean;
  aiUseAbility?: boolean;
  playerAbilityOnCooldown?: boolean;
  aiAbilityOnCooldown?: boolean;
}

export interface TypeClashResult {
  playerFinalStat: number;
  aiFinalStat: number;
  playerHasAdvantage: boolean;
  aiHasAdvantage: boolean;
  playerAbilityUsed: string | null;
  aiAbilityUsed: string | null;
  winner: "player" | "ai" | "draw";
  /** MILF or BRAT winning with type advantage applies 15% debuff for 4 rounds */
  applyDebuffToAi: boolean;
  applyDebuffToPlayer: boolean;
}

function applySingleCardModifiers(params: {
  cardType: CardType;
  baseStat: number;
  hasAdvantage: boolean;
  debuffPct: number;
  useAbility: boolean;
  abilityOnCooldown: boolean;
}): { finalStat: number; abilityUsed: string | null } {
  // Exclusive CUMSLUT is immune to regular type-advantage debuffs
  const effectiveDebuff =
    params.cardType === "CUMSLUT" ? 0 : Math.max(0, params.debuffPct);

  let stat =
    effectiveDebuff > 0
      ? Math.round(params.baseStat * (1 - effectiveDebuff))
      : params.baseStat;

  let abilityUsed: string | null = null;

  // Type advantage +1 bonus (also represents SLUT's All In passive)
  if (params.hasAdvantage) {
    stat += TYPE_ABILITY_CONFIG.advantageStatBonus;
  }

  // Active special abilities (respecting 2-round cooldown)
  if (params.useAbility && !params.abilityOnCooldown) {
    if (params.cardType === "BRAT") {
      stat += TYPE_ABILITY_CONFIG.bratBacktalkBonus;
      abilityUsed = "Backtalk (+1)";
    } else if (params.cardType === "SLUT") {
      stat = Math.round(stat * (1 + TYPE_ABILITY_CONFIG.slutOverdrivePct));
      abilityUsed = "Overdrive (+10%)";
    }
    // CUMSLUT exclusive ability hook kept separate for independent balancing
  }

  return { finalStat: Math.max(1, stat), abilityUsed };
}

export function resolveTypeClash(input: TypeClashInput): TypeClashResult {
  const playerHasAdvantage = hasTypeAdvantage(input.playerType, input.aiType);
  const aiHasAdvantage = hasTypeAdvantage(input.aiType, input.playerType);

  const playerMod = applySingleCardModifiers({
    cardType: input.playerType,
    baseStat: input.playerBaseStat,
    hasAdvantage: playerHasAdvantage,
    debuffPct: input.playerDebuffedPct ?? 0,
    useAbility: Boolean(input.playerUseAbility),
    abilityOnCooldown: Boolean(input.playerAbilityOnCooldown),
  });

  const aiMod = applySingleCardModifiers({
    cardType: input.aiType,
    baseStat: input.aiBaseStat,
    hasAdvantage: aiHasAdvantage,
    debuffPct: input.aiDebuffedPct ?? 0,
    useAbility: Boolean(input.aiUseAbility),
    abilityOnCooldown: Boolean(input.aiAbilityOnCooldown),
  });

  let winner: "player" | "ai" | "draw" = "draw";
  if (playerMod.finalStat > aiMod.finalStat) winner = "player";
  else if (aiMod.finalStat > playerMod.finalStat) winner = "ai";

  // MILF & BRAT apply 15% debuff for 4 rounds when winning with type advantage
  // Regular types cannot debuff CUMSLUT
  const applyDebuffToAi =
    winner === "player" &&
    playerHasAdvantage &&
    (input.playerType === "MILF" || input.playerType === "BRAT") &&
    input.aiType !== "CUMSLUT";

  const applyDebuffToPlayer =
    winner === "ai" &&
    aiHasAdvantage &&
    (input.aiType === "MILF" || input.aiType === "BRAT") &&
    input.playerType !== "CUMSLUT";

  return {
    playerFinalStat: playerMod.finalStat,
    aiFinalStat: aiMod.finalStat,
    playerHasAdvantage,
    aiHasAdvantage,
    playerAbilityUsed: playerMod.abilityUsed,
    aiAbilityUsed: aiMod.abilityUsed,
    winner,
    applyDebuffToAi,
    applyDebuffToPlayer,
  };
}

/**
 * MILF Passive: Reduces incoming damage by 25%.
 */
export function applyTypeDamageReduction(
  rawDamage: number,
  defenderType?: CardType | string | null
): number {
  if (rawDamage <= 0) return 0;
  if (defenderType === "MILF") {
    return Math.max(
      1,
      Math.round(rawDamage * (1 - TYPE_ABILITY_CONFIG.milfDamageReductionPct))
    );
  }
  return rawDamage;
}
