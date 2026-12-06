export type RegularCardType = "MILF" | "BRAT" | "SLUT";
export type ExclusiveCardType = "CUMSLUT";
export type UnclassifiedCardType = "UNCLASSIFIED";
export type CardType = RegularCardType | ExclusiveCardType | UnclassifiedCardType;

export interface TypeClassificationRule {
  type: RegularCardType;
  role: "Defensive" | "Disruptor" | "Offensive";
  /** Configurable tag weights (tag -> score weight) */
  tags: Record<string, number>;
}

/**
 * Central configurable tag mappings & weights for the 3 regular types.
 */
export const REGULAR_TYPE_RULES: TypeClassificationRule[] = [
  {
    type: "MILF",
    role: "Defensive",
    tags: {
      milf: 2,
      mature: 2,
      mom: 2,
      mother: 2,
      "older woman": 2,
      "mature woman": 2,
    },
  },
  {
    type: "BRAT",
    role: "Disruptor",
    tags: {
      brat: 2,
      teasing: 2,
      playful: 1,
      rebellious: 2,
      "dominant teasing": 3,
    },
  },
  {
    type: "SLUT",
    role: "Offensive",
    tags: {
      slut: 2,
      "group sex": 2,
      gangbang: 2,
      bukkake: 2,
      orgy: 2,
      "multiple partners": 2,
    },
  },
];

/**
 * Deterministic tie-breaking order when multiple regular types have equal scores.
 */
export const REGULAR_TYPE_TIE_BREAK_ORDER: RegularCardType[] = [
  "MILF",
  "BRAT",
  "SLUT",
];

/**
 * Separate, configurable exclusive CUMSLUT tag mapping & eligibility config.
 * Kept strictly separate from regular type mappings.
 */
export const CUMSLUT_CLASSIFICATION_CONFIG = {
  type: "CUMSLUT" as const,
  role: "Apex" as const,
  tags: ["cumslut", "cum slut"],
  minMatchedTags: 1,
};

const TAG_ALIASES: Record<string, string> = {
  milfs: "milf",
  "mature women": "mature woman",
  "older women": "older woman",
  mothers: "mother",
  moms: "mom",
  mommy: "mom",
  brats: "brat",
  tease: "teasing",
  "dom teasing": "dominant teasing",
  sluts: "slut",
  "gang bang": "gangbang",
  orgies: "orgy",
  "cum-slut": "cum slut",
  cumsluts: "cumslut",
};

export function normalizeTag(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return TAG_ALIASES[cleaned] ?? cleaned;
}

export interface ClassificationResult {
  cardType: CardType;
  source: string;
  matchedTags: string[];
  classifiedAt: Date;
  scores: Record<RegularCardType, number>;
}

/**
 * Classifies a performer card using normalized TPDB metadata & scene tags.
 * Evaluates regular types first, then CUMSLUT separately, with deterministic
 * tie-breaking and explicit UNCLASSIFIED fallback when nothing matches.
 */
export function classifyCardFromTags(
  rawTags: string[],
  source = "tpdb"
): ClassificationResult {
  const normalizedSet = new Set(
    rawTags.map(normalizeTag).filter((t) => t.length > 0)
  );
  const normalizedList = Array.from(normalizedSet);

  const scores: Record<RegularCardType, number> = {
    MILF: 0,
    BRAT: 0,
    SLUT: 0,
  };
  const regularMatchedTags: Record<RegularCardType, string[]> = {
    MILF: [],
    BRAT: [],
    SLUT: [],
  };

  for (const rule of REGULAR_TYPE_RULES) {
    for (const [signal, weight] of Object.entries(rule.tags)) {
      const normSignal = normalizeTag(signal);
      const matched = normalizedList.some(
        (tag) =>
          tag === normSignal ||
          new RegExp(`\\b${normSignal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(tag)
      );
      if (matched) {
        scores[rule.type] += weight;
        regularMatchedTags[rule.type].push(normSignal);
      }
    }
  }

  // Evaluate CUMSLUT eligibility separately using its dedicated config
  const cumslutMatches: string[] = [];
  for (const signal of CUMSLUT_CLASSIFICATION_CONFIG.tags) {
    const normSignal = normalizeTag(signal);
    const matched = normalizedList.some(
      (tag) =>
        tag === normSignal ||
        new RegExp(`\\b${normSignal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(tag)
    );
    if (matched) {
      cumslutMatches.push(normSignal);
    }
  }

  const now = new Date();
  if (cumslutMatches.length >= CUMSLUT_CLASSIFICATION_CONFIG.minMatchedTags) {
    return {
      cardType: "CUMSLUT",
      source,
      matchedTags: Array.from(new Set(cumslutMatches)),
      classifiedAt: now,
      scores,
    };
  }

  // Highest-scoring regular type with deterministic tie-breaking
  let bestType: RegularCardType | null = null;
  let bestScore = 0;
  for (const candidate of REGULAR_TYPE_TIE_BREAK_ORDER) {
    if (scores[candidate] > bestScore) {
      bestScore = scores[candidate];
      bestType = candidate;
    }
  }

  if (bestType && bestScore > 0) {
    return {
      cardType: bestType,
      source,
      matchedTags: Array.from(new Set(regularMatchedTags[bestType])),
      classifiedAt: now,
      scores,
    };
  }

  return {
    cardType: "UNCLASSIFIED",
    source,
    matchedTags: [],
    classifiedAt: now,
    scores,
  };
}
