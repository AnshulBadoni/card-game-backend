import {
  ContractDifficulty,
  IObjectiveConditions,
  ObjectiveEventType,
  ObjectiveTemplateModel,
} from "./objectiveTemplate.model.js";

export interface SeedTemplateInput {
  slug: string;
  title: string;
  description: string;
  type: ObjectiveEventType;
  difficulty: ContractDifficulty;
  target: number;
  reward: { gold: number; exp: number };
  active: boolean;
  conditions?: IObjectiveConditions;
}

export const DEFAULT_REWARDS: Record<
  ContractDifficulty,
  { gold: number; exp: number }
> = {
  easy: { gold: 30, exp: 20 },
  medium: { gold: 50, exp: 35 },
  hard: { gold: 100, exp: 60 },
};

export const DEFAULT_OBJECTIVE_TEMPLATES: SeedTemplateInput[] = [
  // Easy (5)
  {
    slug: "easy-win-1-battle",
    title: "First Taste of Victory",
    description: "Win 1 battle in any mode.",
    type: "BATTLE_WON",
    difficulty: "easy",
    target: 1,
    reward: DEFAULT_REWARDS.easy,
    active: true,
  },
  {
    slug: "easy-complete-2-battles",
    title: "Club Regular",
    description: "Complete 2 battles in any mode.",
    type: "BATTLE_COMPLETED",
    difficulty: "easy",
    target: 2,
    reward: DEFAULT_REWARDS.easy,
    active: true,
  },
  {
    slug: "easy-play-5-cards",
    title: "Warming the Table",
    description: "Play 5 cards in battles.",
    type: "CARD_PLAYED",
    difficulty: "easy",
    target: 5,
    reward: DEFAULT_REWARDS.easy,
    active: true,
  },
  {
    slug: "easy-buy-1-card",
    title: "Fresh Recruitment",
    description: "Buy 1 card from the market.",
    type: "CARD_PURCHASED",
    difficulty: "easy",
    target: 1,
    reward: DEFAULT_REWARDS.easy,
    active: true,
  },
  {
    slug: "easy-sell-1-card",
    title: "Smart Liquidation",
    description: "Sell 1 card in the market.",
    type: "CARD_SOLD",
    difficulty: "easy",
    target: 1,
    reward: DEFAULT_REWARDS.easy,
    active: true,
  },

  // Medium (5)
  {
    slug: "medium-win-2-battles",
    title: "Double Down",
    description: "Win 2 battles in any mode.",
    type: "BATTLE_WON",
    difficulty: "medium",
    target: 2,
    reward: DEFAULT_REWARDS.medium,
    active: true,
  },
  {
    slug: "medium-play-6-unique-cards",
    title: "Full Roster Showcase",
    description: "Play 6 different cards in battles.",
    type: "CARD_PLAYED",
    difficulty: "medium",
    target: 6,
    reward: DEFAULT_REWARDS.medium,
    active: true,
    conditions: { uniqueCards: true },
  },
  {
    slug: "medium-win-3-unique-cards",
    title: "Diverse Winners",
    description: "Win using 3 different cards.",
    type: "BATTLE_WON_WITH_RARITY",
    difficulty: "medium",
    target: 3,
    reward: DEFAULT_REWARDS.medium,
    active: true,
    conditions: { uniqueCards: true },
  },
  {
    slug: "medium-win-rare-or-higher",
    title: "Elite Showcase",
    description: "Win using a Rare or higher rarity card.",
    type: "BATTLE_WON_WITH_RARITY",
    difficulty: "medium",
    target: 1,
    reward: DEFAULT_REWARDS.medium,
    active: true,
    conditions: { minRarity: "Rare" },
  },
  {
    slug: "medium-acquire-2-cards",
    title: "Market Collector",
    description: "Acquire 2 cards from the market.",
    type: "CARD_PURCHASED",
    difficulty: "medium",
    target: 2,
    reward: DEFAULT_REWARDS.medium,
    active: true,
  },

  // Hard (5)
  {
    slug: "hard-win-3-battles",
    title: "Table Dominance",
    description: "Win 3 battles in any mode.",
    type: "BATTLE_WON",
    difficulty: "hard",
    target: 3,
    reward: DEFAULT_REWARDS.hard,
    active: true,
  },
  {
    slug: "hard-win-no-card-loss",
    title: "Flawless Victory",
    description: "Win a battle without losing a card.",
    type: "BATTLE_WON_WITHOUT_CARD_LOSS",
    difficulty: "hard",
    target: 1,
    reward: DEFAULT_REWARDS.hard,
    active: true,
  },
  {
    slug: "hard-win-common-card",
    title: "Underdog Triumph",
    description: "Win using a Common card.",
    type: "BATTLE_WON_WITH_COMMON",
    difficulty: "hard",
    target: 1,
    reward: DEFAULT_REWARDS.hard,
    active: true,
    conditions: { exactRarity: "Common" },
  },
  {
    slug: "hard-win-quick-duel",
    title: "Quick Draw Champion",
    description: "Win a Quick Duel.",
    type: "BATTLE_MODE_WON",
    difficulty: "hard",
    target: 1,
    reward: DEFAULT_REWARDS.hard,
    active: true,
    conditions: { battleMode: "quick_duel" },
  },
  {
    slug: "hard-win-2-different-modes",
    title: "Versatile Strategist",
    description: "Win 2 different battle modes.",
    type: "BATTLE_MODE_WON",
    difficulty: "hard",
    target: 2,
    reward: DEFAULT_REWARDS.hard,
    active: true,
    conditions: { uniqueModes: true },
  },
];

export async function ensureObjectiveTemplatesSeeded(): Promise<void> {
  for (const tpl of DEFAULT_OBJECTIVE_TEMPLATES) {
    await ObjectiveTemplateModel.updateOne(
      { slug: tpl.slug },
      { $setOnInsert: tpl },
      { upsert: true }
    );
  }
}
