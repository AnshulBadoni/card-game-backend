import type { Rarity } from "../modules/cards/card.model.js";

export interface NastyCategoryRule {
  key: string;
  label: string;
  weight: number;
  keywords: string[];
}

export const OVR_WEIGHTS = {
  face: 0.2,
  ass: 0.15,
  breasts: 0.15,
  kink: 0.1,
  nasty: 0.25,
  pop: 0.15,
} as const;

export const NASTY_CATEGORIES: NastyCategoryRule[] = [
  {
    key: "watersports",
    label: "Watersports",
    weight: 25,
    keywords: [
      "watersport",
      "watersports",
      "golden shower",
      "peeing",
      "piss",
      "urine",
    ],
  },
  {
    key: "bukkake",
    label: "Bukkake",
    weight: 20,
    keywords: ["bukkake"],
  },
  {
    key: "orgy",
    label: "Orgy",
    weight: 20,
    keywords: ["orgy", "group sex", "foursome"],
  },
  {
    key: "gangbang",
    label: "Gangbang",
    weight: 15,
    keywords: ["gangbang", "gang bang"],
  },
  {
    key: "bdsm",
    label: "BDSM",
    weight: 15,
    keywords: [
      "bdsm",
      "bondage",
      "domination",
      "femsub",
      "slave",
      "humiliation",
      "choking",
      "spanking",
    ],
  },
  {
    key: "exhibitionism",
    label: "Exhibitionism",
    weight: 5,
    keywords: ["exhibitionism", "public", "outdoors", "voyeur", "flashing"],
  },
];

export interface NastyCategoryCheck {
  key: string;
  label: string;
  weight: number;
  bonusPoints: number;
  matched: boolean;
  matchedKeywords: string[];
}

export interface NastyResult {
  score: number;
  base: number;
  bonus: number;
  totalScenes: number;
  sampledScenes: number;
  matchedCategories: string[];
  categoryChecks: NastyCategoryCheck[];
  pending?: boolean;
}

export interface PerformerAttributesInput {
  face: number;
  ass: number;
  breasts: number;
  kink: number;
  nasty: number;
  pop: number;
}

function clamp(min: number, max: number, value: number): number {
  return Math.max(min, Math.min(max, value));
}

export function computeFace(rating?: number | null): number {
  if (typeof rating !== "number" || Number.isNaN(rating) || rating <= 0) {
    return 65;
  }
  return clamp(50, 95, Math.round(45 + rating * 10));
}

export function computeAss(measurements?: string | null): number {
  if (!measurements) return 65;
  const nums = measurements.match(/\d{2}/g);
  if (!nums || nums.length < 3) return 65;
  const waist = Number(nums[1]);
  const hip = Number(nums[2]);
  if (!waist || !hip) return 65;
  return clamp(45, 98, Math.round(65 + (hip - waist) * 1.2));
}

export function computeBreasts(
  cupSize?: string | null,
  measurements?: string | null
): number {
  const src = (cupSize || measurements || "").toUpperCase();
  const match = src.match(/\b\d{2}\s*([A-Z]{1,4})\b/);
  const cup = match ? match[1] : src.replace(/[^A-Z]/g, "");
  if (!cup) return 65;
  if (
    cup.startsWith("G") ||
    cup.startsWith("H") ||
    cup.startsWith("I") ||
    cup.startsWith("J")
  ) {
    return 96;
  }
  if (cup === "DDD" || cup === "F" || cup === "FF") return 90;
  if (cup === "DD" || cup === "E") return 84;
  if (cup === "D") return 78;
  if (cup === "C") return 70;
  if (cup === "B") return 60;
  if (cup === "A" || cup === "AA") return 50;
  return 65;
}

function parseBooleanTrait(val?: string | boolean | null): boolean | null {
  if (typeof val === "boolean") return val;
  if (val == null) return null;
  const s = String(val).trim().toLowerCase();
  if (!s) return null;
  if (s === "no" || s === "none" || s === "false" || s === "0") return false;
  return true;
}

export function computeKink(
  tattoos?: string | boolean | null,
  piercings?: string | boolean | null
): number {
  const t = parseBooleanTrait(tattoos);
  const p = parseBooleanTrait(piercings);
  if (t === null && p === null) {
    return 50;
  }
  return clamp(40, 96, 50 + (t === true ? 15 : 0) + (p === true ? 15 : 0));
}

export function computeNastyFromScenes(
  totalScenes: number,
  sceneCorpus: string[],
  options?: { fetchFailed?: boolean; previousNasty?: number }
): NastyResult {
  if (options?.fetchFailed) {
    return {
      score: clamp(1, 100, Math.round(options.previousNasty ?? 1)),
      base: 0,
      bonus: 0,
      totalScenes: 0,
      sampledScenes: 0,
      matchedCategories: [],
      categoryChecks: [],
      pending: true,
    };
  }

  const n = Math.max(0, totalScenes);
  if (n === 0) {
    return {
      score: 1,
      base: 0,
      bonus: 0,
      totalScenes: 0,
      sampledScenes: sceneCorpus.length,
      matchedCategories: [],
      categoryChecks: NASTY_CATEGORIES.map((cat) => ({
        key: cat.key,
        label: cat.label,
        weight: cat.weight,
        bonusPoints: 60 * (cat.weight / 100),
        matched: false,
        matchedKeywords: [],
      })),
    };
  }

  const base = 40 * Math.min(1, Math.log(1 + n) / Math.log(2001));
  const lowerCorpus = sceneCorpus.map((s) => s.toLowerCase());
  const matchedCategories: string[] = [];
  const categoryChecks: NastyCategoryCheck[] = [];
  let weightRatioSum = 0;

  for (const cat of NASTY_CATEGORIES) {
    const matchedKeywords = cat.keywords.filter((kw) => {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\b${escaped}\\b`, "i");
      return lowerCorpus.some((entry) => re.test(entry));
    });
    const found = matchedKeywords.length > 0;
    const bonusPoints = 60 * (cat.weight / 100);
    if (found) {
      matchedCategories.push(cat.label);
      weightRatioSum += cat.weight / 100;
    }
    categoryChecks.push({
      key: cat.key,
      label: cat.label,
      weight: cat.weight,
      bonusPoints,
      matched: found,
      matchedKeywords,
    });
  }

  const bonus = 60 * weightRatioSum;
  const raw = Math.min(100, base + bonus);
  const score = clamp(1, 100, Math.round(raw));

  return {
    score,
    base,
    bonus,
    totalScenes: n,
    sampledScenes: sceneCorpus.length,
    matchedCategories,
    categoryChecks,
  };
}

export function computePop(rating?: number | null): number {
  if (typeof rating !== "number" || Number.isNaN(rating) || rating <= 0) {
    return 65;
  }
  return clamp(40, 95, Math.round(rating * 19));
}

export function computeOverall(attrs: PerformerAttributesInput): number {
  const raw =
    attrs.face * OVR_WEIGHTS.face +
    attrs.ass * OVR_WEIGHTS.ass +
    attrs.breasts * OVR_WEIGHTS.breasts +
    attrs.kink * OVR_WEIGHTS.kink +
    attrs.nasty * OVR_WEIGHTS.nasty +
    attrs.pop * OVR_WEIGHTS.pop;
  return clamp(1, 100, Math.round(raw));
}

export const DEFAULT_RARITY_PRICES: Record<Rarity, number> = {
  Common: 550,
  Rare: 1050,
  Epic: 2050,
  Legendary: 5050,
};

export interface PricingFormulaConfig {
  ovrReference: number;
  ovrExponent: number;
  ovrMinMult: number;
  ovrMaxMult: number;
  maxStatWeight: number; // e.g. 0.60
  top2Weight: number; // e.g. 0.40
  specRatePerPoint: number; // e.g. 0.012
  maxSpecPremium: number; // e.g. 0.30
  minPrice: number; // e.g. 10
}

export const DEFAULT_PRICING_FORMULA: PricingFormulaConfig = {
  ovrReference: 75,
  ovrExponent: 1.6,
  ovrMinMult: 0.75,
  ovrMaxMult: 1.4,
  maxStatWeight: 0.6,
  top2Weight: 0.4,
  specRatePerPoint: 0.012,
  maxSpecPremium: 0.3,
  minPrice: 10,
};

export function computeCardPrice(params: {
  rarity: Rarity;
  overall: number;
  attributes: PerformerAttributesInput;
  rarityPrices?: Partial<Record<Rarity, number>>;
  formula?: Partial<PricingFormulaConfig>;
}): number {
  const prices = { ...DEFAULT_RARITY_PRICES, ...params.rarityPrices };
  const f = { ...DEFAULT_PRICING_FORMULA, ...params.formula };
  const base = prices[params.rarity] ?? prices.Common;

  const ovrRatio = Math.max(0.01, params.overall / Math.max(1, f.ovrReference));
  const mOvr = clamp(f.ovrMinMult, f.ovrMaxMult, Math.pow(ovrRatio, f.ovrExponent));

  const sorted = [
    params.attributes.face,
    params.attributes.ass,
    params.attributes.breasts,
    params.attributes.kink,
    params.attributes.nasty,
    params.attributes.pop ?? 80,
  ].sort((a, b) => b - a);
  const maxStat = sorted[0] ?? params.overall;
  const top2Avg = ((sorted[0] ?? params.overall) + (sorted[1] ?? params.overall)) / 2;

  const s =
    f.maxStatWeight * (maxStat - params.overall) +
    f.top2Weight * (top2Avg - params.overall);
  const mSpec = 1 + Math.min(f.maxSpecPremium, Math.max(0, s) * f.specRatePerPoint);

  return Math.max(f.minPrice, Math.round(base * mOvr * mSpec));
}

export function computeRarityAndPrice(
  ovr: number,
  customPrices?: Partial<Record<Rarity, number>>
): {
  rarity: Rarity;
  price: number;
} {
  const prices = { ...DEFAULT_RARITY_PRICES, ...customPrices };
  if (ovr >= 92) return { rarity: "Legendary", price: prices.Legendary };
  if (ovr >= 86) return { rarity: "Epic", price: prices.Epic };
  if (ovr >= 75) return { rarity: "Rare", price: prices.Rare };
  return { rarity: "Common", price: prices.Common };
}

export function calculatePerformerStats(
  input: {
    rating?: number | null;
    measurements?: string | null;
    cupSize?: string | null;
    tattoos?: string | boolean | null;
    piercings?: string | boolean | null;
    totalScenes: number;
    sceneCorpus: string[];
    fetchFailed?: boolean;
    previousNasty?: number;
  },
  customPrices?: Partial<Record<Rarity, number>>,
  customFormula?: Partial<PricingFormulaConfig>
) {
  const face = computeFace(input.rating);
  const ass = computeAss(input.measurements);
  const breasts = computeBreasts(input.cupSize, input.measurements);
  const kink = computeKink(input.tattoos, input.piercings);
  const nastyBreakdown = computeNastyFromScenes(
    input.totalScenes,
    input.sceneCorpus,
    {
      fetchFailed: input.fetchFailed,
      previousNasty: input.previousNasty,
    }
  );
  const nasty = nastyBreakdown.score;
  const pop = computePop(input.rating);

  const attributes: PerformerAttributesInput = {
    face,
    ass,
    breasts,
    kink,
    nasty,
    pop,
  };
  const overall = computeOverall(attributes);
  const { rarity } = computeRarityAndPrice(overall, customPrices);
  const price = computeCardPrice({
    rarity,
    overall,
    attributes,
    rarityPrices: customPrices,
    formula: customFormula,
  });

  return {
    attributes,
    overall,
    rarity,
    price,
    nastyBreakdown,
  };
}
