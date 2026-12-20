export type SynergyBattleAttribute = "face" | "ass" | "kink" | "breasts" | "nasty" | "pop";

export interface SynergyCardInput {
  id: string;
  name: string;
  series: string;
  rarity: string;
  cardType?: string;
  overall: number;
  attributes: Record<SynergyBattleAttribute, number>;
}

export interface SynergyRulesInput {
  enabled?: boolean;
  seriesTwoBonus?: number;
  seriesThreeBonus?: number;
  typeSpecialistBonus?: number;
  balancedSquadBonus?: number;
  balancedSquadHpBonus?: number;
  specialistStatThreshold?: number;
  specialistStatBonus?: number;
  maxTotalStatBonus?: number;
}

export interface ActiveSynergy {
  id: string;
  label: string;
  category: "series" | "type" | "composition" | "specialization";
  description: string;
  statBonus: number;
  hpBonus: number;
  targetAttribute: SynergyBattleAttribute | "all";
  matchingCardIds: string[];
}

export interface CardSynergyBonus {
  allStats: number;
  byAttr: Partial<Record<SynergyBattleAttribute, number>>;
  hp: number;
}

export interface DeckSynergyResult {
  activeSynergies: ActiveSynergy[];
  perCardBonuses: Record<string, CardSynergyBonus>;
  summary: {
    avgOvr: number;
    totalHpBonus: number;
    totalStatBonus: number;
    rarityCounts: Record<string, number>;
    typeCounts: Record<string, number>;
    attributeAverages: Record<SynergyBattleAttribute, number>;
  };
}

export const DEFAULT_SYNERGY_RULES: Required<SynergyRulesInput> = {
  enabled: true,
  seriesTwoBonus: 2,
  seriesThreeBonus: 4,
  typeSpecialistBonus: 3,
  balancedSquadBonus: 1,
  balancedSquadHpBonus: 1,
  specialistStatThreshold: 85,
  specialistStatBonus: 1,
  maxTotalStatBonus: 6,
};

const TYPE_SIGNATURE_ATTR: Record<string, SynergyBattleAttribute> = {
  MILF: "breasts",
  BRAT: "face",
  SLUT: "ass",
  CUMSLUT: "nasty",
};

const ATTRS: SynergyBattleAttribute[] = ["face", "ass", "kink", "breasts", "nasty", "pop"];

export function evaluateDeckSynergies(
  cards: SynergyCardInput[],
  rulesInput?: SynergyRulesInput
): DeckSynergyResult {
  const rules: Required<SynergyRulesInput> = {
    ...DEFAULT_SYNERGY_RULES,
    ...(rulesInput ?? {}),
  };

  const perCardBonuses: Record<string, CardSynergyBonus> = {};
  for (const card of cards) {
    perCardBonuses[card.id] = { allStats: 0, byAttr: {}, hp: 0 };
  }

  const rarityCounts: Record<string, number> = {
    Common: 0,
    Rare: 0,
    Epic: 0,
    Legendary: 0,
  };
  const typeCounts: Record<string, number> = {};
  const attrTotals: Record<SynergyBattleAttribute, number> = {
    face: 0,
    ass: 0,
    kink: 0,
    breasts: 0,
    nasty: 0,
    pop: 0,
  };

  let ovrSum = 0;
  for (const card of cards) {
    ovrSum += card.overall || 0;
    rarityCounts[card.rarity] = (rarityCounts[card.rarity] ?? 0) + 1;
    const t = card.cardType && card.cardType !== "UNCLASSIFIED" ? card.cardType : "UNCLASSIFIED";
    typeCounts[t] = (typeCounts[t] ?? 0) + 1;
    for (const attr of ATTRS) {
      attrTotals[attr] += card.attributes?.[attr] ?? 0;
    }
  }

  const count = cards.length;
  const attributeAverages: Record<SynergyBattleAttribute, number> = {
    face: count ? Math.round(attrTotals.face / count) : 0,
    ass: count ? Math.round(attrTotals.ass / count) : 0,
    kink: count ? Math.round(attrTotals.kink / count) : 0,
    breasts: count ? Math.round(attrTotals.breasts / count) : 0,
    nasty: count ? Math.round(attrTotals.nasty / count) : 0,
    pop: count ? Math.round(attrTotals.pop / count) : 0,
  };

  const activeSynergies: ActiveSynergy[] = [];

  if (!rules.enabled || count === 0) {
    return {
      activeSynergies,
      perCardBonuses,
      summary: {
        avgOvr: count ? Math.round(ovrSum / count) : 0,
        totalHpBonus: 0,
        totalStatBonus: 0,
        rarityCounts,
        typeCounts,
        attributeAverages,
      },
    };
  }

  // 1. Series Synergy: 2+ cards sharing a series
  const bySeries = new Map<string, SynergyCardInput[]>();
  for (const card of cards) {
    const key = (card.series || "").trim().toLowerCase();
    if (!key) continue;
    const arr = bySeries.get(key) ?? [];
    arr.push(card);
    bySeries.set(key, arr);
  }
  for (const [, group] of bySeries.entries()) {
    if (group.length >= 2) {
      const bonus = group.length >= 3 ? rules.seriesThreeBonus : rules.seriesTwoBonus;
      if (bonus > 0) {
        const displaySeries = group[0].series;
        activeSynergies.push({
          id: `series-${displaySeries.toLowerCase().replace(/\s+/g, "-")}`,
          label: `${displaySeries} Link (${group.length})`,
          category: "series",
          description: `+${bonus} all attributes to ${group.length} cards from ${displaySeries}.`,
          statBonus: bonus,
          hpBonus: 0,
          targetAttribute: "all",
          matchingCardIds: group.map((c) => c.id),
        });
        for (const c of group) {
          perCardBonuses[c.id].allStats += bonus;
        }
      }
    }
  }

  // 2. Type Specialist Synergy: 2+ cards of the same classified type boost their signature stat
  const byType = new Map<string, SynergyCardInput[]>();
  for (const card of cards) {
    if (!card.cardType || card.cardType === "UNCLASSIFIED") continue;
    const arr = byType.get(card.cardType) ?? [];
    arr.push(card);
    byType.set(card.cardType, arr);
  }
  for (const [cardType, group] of byType.entries()) {
    const sigAttr = TYPE_SIGNATURE_ATTR[cardType];
    if (group.length >= 2 && sigAttr && rules.typeSpecialistBonus > 0) {
      activeSynergies.push({
        id: `type-${cardType.toLowerCase()}`,
        label: `${cardType} Focus (${group.length})`,
        category: "type",
        description: `+${rules.typeSpecialistBonus} ${sigAttr.toUpperCase()} for ${group.length} ${cardType} cards.`,
        statBonus: rules.typeSpecialistBonus,
        hpBonus: 0,
        targetAttribute: sigAttr,
        matchingCardIds: group.map((c) => c.id),
      });
      for (const c of group) {
        perCardBonuses[c.id].byAttr[sigAttr] =
          (perCardBonuses[c.id].byAttr[sigAttr] ?? 0) + rules.typeSpecialistBonus;
      }
    }
  }

  // 3. Balanced Composition Synergy: 3+ distinct classified types in the squad
  if (byType.size >= 3 && (rules.balancedSquadBonus > 0 || rules.balancedSquadHpBonus > 0)) {
    activeSynergies.push({
      id: "composition-balanced",
      label: `Balanced Squad (${byType.size} Types)`,
      category: "composition",
      description: `+${rules.balancedSquadBonus} all stats & +${rules.balancedSquadHpBonus} HP to all squad cards.`,
      statBonus: rules.balancedSquadBonus,
      hpBonus: rules.balancedSquadHpBonus,
      targetAttribute: "all",
      matchingCardIds: cards.map((c) => c.id),
    });
    for (const c of cards) {
      perCardBonuses[c.id].allStats += rules.balancedSquadBonus;
      perCardBonuses[c.id].hp += rules.balancedSquadHpBonus;
    }
  }

  // 4. Attribute Specialization: cards with a peak attribute >= threshold gain a small specialist edge
  if (rules.specialistStatBonus > 0 && count >= 2) {
    const specialistIds: string[] = [];
    for (const c of cards) {
      let topAttr: SynergyBattleAttribute = "face";
      let topVal = -1;
      for (const attr of ATTRS) {
        const val = c.attributes?.[attr] ?? 0;
        if (val > topVal) {
          topVal = val;
          topAttr = attr;
        }
      }
      if (topVal >= rules.specialistStatThreshold) {
        specialistIds.push(c.id);
        perCardBonuses[c.id].byAttr[topAttr] =
          (perCardBonuses[c.id].byAttr[topAttr] ?? 0) + rules.specialistStatBonus;
      }
    }
    if (specialistIds.length > 0) {
      activeSynergies.push({
        id: "spec-peak",
        label: `Ace Specialists (${specialistIds.length})`,
        category: "specialization",
        description: `+${rules.specialistStatBonus} to each specialist's signature attribute (${rules.specialistStatThreshold}+).`,
        statBonus: rules.specialistStatBonus,
        hpBonus: 0,
        targetAttribute: "all",
        matchingCardIds: specialistIds,
      });
    }
  }

  // Clamp per-card attribute bonuses to maxTotalStatBonus to prevent stat inflation
  let totalHpBonus = 0;
  let totalStatBonus = 0;
  for (const card of cards) {
    const b = perCardBonuses[card.id];
    b.allStats = Math.min(b.allStats, rules.maxTotalStatBonus);
    for (const attr of ATTRS) {
      const specific = b.byAttr[attr] ?? 0;
      const combined = Math.min(rules.maxTotalStatBonus, b.allStats + specific);
      b.byAttr[attr] = Math.max(0, combined - b.allStats);
    }
    totalHpBonus += b.hp;
    totalStatBonus += b.allStats;
  }

  return {
    activeSynergies,
    perCardBonuses,
    summary: {
      avgOvr: count ? Math.round(ovrSum / count) : 0,
      totalHpBonus,
      totalStatBonus,
      rarityCounts,
      typeCounts,
      attributeAverages,
    },
  };
}

export function getCardAttributeSynergyBonus(
  perCardBonuses: Record<string, CardSynergyBonus> | undefined,
  cardId: string,
  attr: SynergyBattleAttribute,
  maxTotalStatBonus = DEFAULT_SYNERGY_RULES.maxTotalStatBonus
): number {
  if (!perCardBonuses) return 0;
  const entry = perCardBonuses[cardId];
  if (!entry) return 0;
  const total = (entry.allStats ?? 0) + (entry.byAttr?.[attr] ?? 0);
  return Math.min(maxTotalStatBonus, Math.max(0, total));
}
