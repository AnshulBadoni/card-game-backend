import { DialogueTemplateModel, DialogueTrigger } from "./dialogue.model.js";
import { BattleAttribute, BotPersonality } from "../bots/bot.model.js";

interface NarrativeVars {
  bot: string;
  playerCard?: string;
  aiCard?: string;
  attr?: string;
  playerVal?: number;
  aiVal?: number;
  damage?: number;
  hpLeft?: number;
  relation_1?: string; relation_2?: string; relation_3?: string;
  relation_1_role?: string; relation_2_role?: string; relation_3_role?: string;
}

const FALLBACKS: Record<DialogueTrigger, string> = {
  match_start: "{bot} steps into the arena and draws an opening hand.",
  round_win:
    "{playerCard} overwhelms {aiCard} in {attr} ({playerVal} vs {aiVal}) for -{damage} HP!",
  round_loss:
    "{bot}'s {aiCard} strikes {playerCard} in {attr} ({aiVal} vs {playerVal}) for -{damage} HP.",
  round_draw:
    "{playerCard} and {aiCard} clash evenly in {attr} ({playerVal} vs {aiVal}).",
  card_destroyed:
    "{bot} destroyed your {playerCard} with a devastating {attr} strike!",
  match_win: "Victory! You defeated {bot} and claimed the arena prize.",
  match_loss: "{bot} wins this match. Upgrade your deck and challenge again!",
  end_story_win:
    "As the dust settles, {bot} tips their glass to you: 'You earned every coin tonight.'",
  // Never put authored character dialogue here. The admin's End Story (Loss)
  // templates are authoritative; this neutral line is only a system fallback.
  end_story_loss: "The match is over. Review your deck and try again when you're ready.",
};

export async function buildDynamicNarrative(
  trigger: DialogueTrigger,
  personality: BotPersonality,
  attribute: BattleAttribute | "any",
  vars: NarrativeVars,
  fetish = "any"
): Promise<string> {
  const normalize = (value: unknown) => String(value ?? "any").trim().toLowerCase();
  const wantedFetish = normalize(fetish);
  const wantedPersonality = normalize(personality);
  const wantedAttribute = normalize(attribute);

  // Fetch by event first, then match filters case-insensitively. This avoids a
  // configured template being missed because an admin/player used different casing.
  const allForTrigger = await DialogueTemplateModel.find({ trigger });
  const candidates = allForTrigger.filter((candidate) => {
    const candidateFetish = normalize(candidate.fetish);
    const candidatePersonality = normalize(candidate.personality);
    const candidateAttribute = normalize(candidate.attribute);
    return (candidateFetish === "any" || (wantedFetish !== "any" && candidateFetish === wantedFetish))
      && (candidatePersonality === "any" || candidatePersonality === wantedPersonality)
      && (candidateAttribute === "any" || (wantedAttribute !== "any" && candidateAttribute === wantedAttribute));
  });

  // Most-specific template wins: fetish, then personality, then attribute.
  // Randomize only among templates with the same best specificity.
  const score = (candidate: any) =>
    (wantedFetish !== "any" && normalize(candidate.fetish) === wantedFetish ? 1000 : 0)
    + (normalize(candidate.personality) === wantedPersonality ? 100 : 0)
    + (wantedAttribute !== "any" && normalize(candidate.attribute) === wantedAttribute ? 10 : 0);
  const bestScore = candidates.reduce((best, candidate) => Math.max(best, score(candidate)), -1);
  const bestCandidates = candidates.filter((candidate) => score(candidate) === bestScore);
  const chosen = bestCandidates.length > 0
    ? bestCandidates[Math.floor(Math.random() * bestCandidates.length)].templateText
    : FALLBACKS[trigger];

  return chosen
    .replaceAll("{bot}", vars.bot)
    .replaceAll("{playerCard}", vars.playerCard ?? "Your card")
    .replaceAll("{aiCard}", vars.aiCard ?? "Opponent card")
    .replaceAll("{attr}", (vars.attr ?? "stat").toUpperCase())
    .replaceAll("{playerVal}", String(vars.playerVal ?? 0))
    .replaceAll("{aiVal}", String(vars.aiVal ?? 0))
    .replaceAll("{damage}", String(vars.damage ?? 1))
    .replaceAll("{hpLeft}", String(vars.hpLeft ?? 0))
    .replaceAll("{relation_1}", vars.relation_1 ?? "someone important")
    .replaceAll("{relation_2}", vars.relation_2 ?? "someone important")
    .replaceAll("{relation_3}", vars.relation_3 ?? "someone important")
    .replaceAll("{relation_1_role}", vars.relation_1_role ?? "someone important")
    .replaceAll("{relation_2_role}", vars.relation_2_role ?? "someone important")
    .replaceAll("{relation_3_role}", vars.relation_3_role ?? "someone important");
}
