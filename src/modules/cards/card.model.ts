import mongoose, { Document, Schema } from "mongoose";
import type { CardType } from "../../utils/typeClassifier.js";
import type { ICardSpecialAbility } from "../../utils/specialAbilityEngine.js";

export type Rarity = "Common" | "Rare" | "Epic" | "Legendary";

export interface ICard extends Document {
  slug?: string;
  name: string;
  series: string;
  year: number;
  countryCode: string;
  rarity: Rarity;
  cardType: CardType;
  classification?: {
    source?: string;
    matchedTags?: string[];
    classifiedAt?: Date;
  };
  overall: number;
  hearts: number;
  maxHearts: number;
  price: number;
  attributes: {
    face: number;
    ass: number;
    kink: number;
    breasts: number;
    nasty: number;
    pop: number;
  };
  portraitUrl: string;
  levelPortraits?: { level: number; imageUrl: string }[];
  winVideoUrl?: string;
  loseVideoUrl?: string;
  winVideoUrls?: string[];
  loseVideoUrls?: string[];
  bio?: {
    tpdbId?: string;
    nationality?: string;
    eyeColor?: string;
    hairColor?: string;
    height?: string;
    measurements?: string;
    cupSize?: string;
    tattoos?: string;
    piercings?: string;
    traits?: string[];
  };
  isStarter?: boolean;
  limitedOnly?: boolean;
  specialAbility?: ICardSpecialAbility;
  active: boolean;
  createdAt: Date;
}

const cardSchema = new Schema<ICard>(
  {
    slug: { type: String, unique: true, sparse: true },
    name: { type: String, required: true, trim: true },
    series: { type: String, required: true, trim: true },
    year: { type: Number, required: true, default: 2022 },
    countryCode: { type: String, required: true, default: "US", uppercase: true },
    rarity: {
      type: String,
      enum: ["Common", "Rare", "Epic", "Legendary"],
      required: true,
    },
    cardType: {
      type: String,
      enum: ["MILF", "BRAT", "SLUT", "CUMSLUT", "UNCLASSIFIED"],
      default: "UNCLASSIFIED",
    },
    classification: {
      source: { type: String, default: "manual" },
      matchedTags: { type: [String], default: [] },
      classifiedAt: { type: Date },
    },
    overall: { type: Number, required: true, min: 1, max: 100 },
    hearts: { type: Number, default: 6 },
    maxHearts: { type: Number, default: 6 },
    price: { type: Number, required: true, min: 10 },
    attributes: {
      face: { type: Number, required: true, min: 1, max: 100 },
      ass: { type: Number, required: true, min: 1, max: 100 },
      kink: { type: Number, required: true, min: 1, max: 100 },
      breasts: { type: Number, required: true, min: 1, max: 100 },
      nasty: { type: Number, required: true, min: 1, max: 100 },
      pop: { type: Number, default: 80, min: 1, max: 100 },
    },
    portraitUrl: { type: String, default: "" },
    levelPortraits: {
      type: [
        {
          level: { type: Number, required: true, min: 2 },
          imageUrl: { type: String, required: true },
        },
      ],
      default: [],
    },
    winVideoUrl: { type: String, default: "" },
    loseVideoUrl: { type: String, default: "" },
    winVideoUrls: { type: [String], default: [] },
    loseVideoUrls: { type: [String], default: [] },
    bio: {
      tpdbId: String,
      nationality: String,
      eyeColor: String,
      hairColor: String,
      height: String,
      measurements: String,
      cupSize: String,
      tattoos: String,
      piercings: String,
      traits: [String],
    },
    isStarter: { type: Boolean, default: false },
    limitedOnly: { type: Boolean, default: false },
    specialAbility: {
      enabled: { type: Boolean, default: false },
      name: { type: String, default: "", trim: true },
      description: { type: String, default: "", trim: true },
      category: {
        type: String,
        enum: ["power_strike", "critical_strike", "stat_disruption", "comeback", "shield_breaker"],
        default: "power_strike",
      },
      powerRequired: { type: Number, default: 100, min: 50, max: 100 },
      bonusDamage: { type: Number, default: 2, min: 0, max: 10 },
      critChancePct: { type: Number, default: 35, min: 0, max: 100 },
      critMultiplier: { type: Number, default: 1.75, min: 1, max: 3 },
      statDebuffAmount: { type: Number, default: 6, min: 0, max: 25 },
      comebackHpThreshold: { type: Number, default: 3, min: 1, max: 10 },
      shieldBypassPct: { type: Number, default: 50, min: 0, max: 100 },
      cooldownRounds: { type: Number, default: 0, min: 0, max: 5 },
    },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export function computeCardHp(overall: number): number {
  if (overall >= 90) return 10;
  if (overall >= 86) return 8;
  if (overall >= 82) return 6;
  if (overall >= 74) return 4;
  if (overall >= 65) return 3;
  return 2;
}

export const RARITY_STAT_CAP: Record<Rarity, number> = {
  Common: 82,
  Rare: 88,
  Epic: 94,
  Legendary: 99,
};

export const MAX_UPGRADE_STAT_BONUS = 12;

export function getRarityStatCap(rarity?: string): number {
  if (rarity === "Common") return RARITY_STAT_CAP.Common;
  if (rarity === "Rare") return RARITY_STAT_CAP.Rare;
  if (rarity === "Epic") return RARITY_STAT_CAP.Epic;
  return RARITY_STAT_CAP.Legendary;
}

export function getCardUpgradeBonuses(stars = 1, cardLevel = 1) {
  const s = Math.max(1, stars);
  const lv = Math.max(1, cardLevel);
  return {
    statBonus: Math.min(MAX_UPGRADE_STAT_BONUS, (s - 1) * 2 + (lv - 1) * 2),
    hpBonus: Math.min(6, (s - 1) + (lv - 1)),
  };
}

export function applyCardUpgradeBonuses<
  T extends {
    rarity?: string;
    overall: number;
    hp: number;
    hearts: number;
    maxHearts: number;
    portraitUrl?: string;
    levelPortraits?: { level: number; imageUrl: string }[];
    attributes: {
      face: number;
      ass: number;
      kink: number;
      breasts: number;
      nasty: number;
      pop: number;
    };
  }
>(formatted: T, stars = 1, cardLevel = 1): T {
  const { statBonus, hpBonus } = getCardUpgradeBonuses(stars, cardLevel);
  let resolvedPortrait = formatted.portraitUrl;
  if (formatted.levelPortraits?.length && cardLevel > 1) {
    const match = [...formatted.levelPortraits]
      .filter((lp) => lp.imageUrl && lp.level <= cardLevel)
      .sort((a, b) => b.level - a.level)[0];
    if (match) resolvedPortrait = match.imageUrl;
  }
  if (statBonus === 0 && hpBonus === 0 && resolvedPortrait === formatted.portraitUrl) {
    return formatted;
  }
  const cap = getRarityStatCap(formatted.rarity);
  const bump = (v: number) => Math.max(v, Math.min(cap, v + statBonus));
  return {
    ...formatted,
    ...(resolvedPortrait !== undefined ? { portraitUrl: resolvedPortrait } : {}),
    overall: Math.max(formatted.overall, Math.min(cap, formatted.overall + statBonus)),
    hp: formatted.hp + hpBonus,
    hearts: formatted.hearts + hpBonus,
    maxHearts: formatted.maxHearts + hpBonus,
    attributes: {
      face: bump(formatted.attributes.face),
      ass: bump(formatted.attributes.ass),
      kink: bump(formatted.attributes.kink),
      breasts: bump(formatted.attributes.breasts),
      nasty: bump(formatted.attributes.nasty),
      pop: bump(formatted.attributes.pop),
    },
  };
}

export function formatCard(card: ICard) {
  return {
    id: card._id.toString(),
    name: card.name,
    series: card.series,
    year: card.year,
    countryCode: card.countryCode,
    rarity: card.rarity,
    cardType: card.cardType ?? "UNCLASSIFIED",
    classification: card.classification
      ? {
          source: card.classification.source ?? "manual",
          matchedTags: card.classification.matchedTags ?? [],
          classifiedAt: card.classification.classifiedAt
            ? card.classification.classifiedAt.toISOString()
            : undefined,
        }
      : undefined,
    overall: card.overall,
    hp: computeCardHp(card.overall),
    hearts: card.hearts,
    maxHearts: card.maxHearts,
    price: card.price,
    attributes: {
      face: card.attributes.face,
      ass: card.attributes.ass,
      kink: card.attributes.kink,
      breasts: card.attributes.breasts,
      nasty: card.attributes.nasty,
      pop: card.attributes.pop ?? 80,
    },
    portraitUrl: card.portraitUrl,
    levelPortraits: (card.levelPortraits ?? []).map((lp) => ({
      level: lp.level,
      imageUrl: lp.imageUrl,
    })),
    winVideoUrl: card.winVideoUrl ?? "",
    loseVideoUrl: card.loseVideoUrl ?? "",
    winVideoUrls:
      card.winVideoUrls && card.winVideoUrls.length > 0
        ? card.winVideoUrls
        : card.winVideoUrl
        ? [card.winVideoUrl]
        : [],
    loseVideoUrls:
      card.loseVideoUrls && card.loseVideoUrls.length > 0
        ? card.loseVideoUrls
        : card.loseVideoUrl
        ? [card.loseVideoUrl]
        : [],
    bio: card.bio,
    limitedOnly: Boolean(card.limitedOnly),
    specialAbility: card.specialAbility?.name
      ? {
          enabled: Boolean(card.specialAbility.enabled),
          name: card.specialAbility.name,
          description: card.specialAbility.description ?? "",
          category: card.specialAbility.category ?? "power_strike",
          powerRequired: card.specialAbility.powerRequired ?? 100,
          bonusDamage: card.specialAbility.bonusDamage ?? 2,
          critChancePct: card.specialAbility.critChancePct ?? 35,
          critMultiplier: card.specialAbility.critMultiplier ?? 1.75,
          statDebuffAmount: card.specialAbility.statDebuffAmount ?? 6,
          comebackHpThreshold: card.specialAbility.comebackHpThreshold ?? 3,
          shieldBypassPct: card.specialAbility.shieldBypassPct ?? 50,
          cooldownRounds: card.specialAbility.cooldownRounds ?? 0,
        }
      : undefined,
  };
}

export const CardModel = mongoose.model<ICard>("Card", cardSchema);
