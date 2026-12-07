import { describe, expect, it } from "vitest";
import {
  classifyCardFromTags,
  normalizeTag,
} from "../typeClassifier.js";
import {
  applyTypeDamageReduction,
  hasTypeAdvantage,
  resolveTypeClash,
} from "../typeBattleMechanics.js";

describe("Card Type Classification & Battle Mechanics", () => {
  it("normalizes tags and classifies MILF, BRAT, SLUT, CUMSLUT, and UNCLASSIFIED", () => {
    expect(normalizeTag("  MILFs ")).toBe("milf");
    expect(normalizeTag("Gang  Bang")).toBe("gangbang");

    expect(classifyCardFromTags(["Mature Woman", "MILF"]).cardType).toBe("MILF");
    expect(classifyCardFromTags(["Teasing", "Rebellious"]).cardType).toBe("BRAT");
    expect(classifyCardFromTags(["Gangbang", "Orgy"]).cardType).toBe("SLUT");
    expect(classifyCardFromTags(["MILF", "Cum Slut"]).cardType).toBe("CUMSLUT");
    expect(classifyCardFromTags(["Glamour", "Solo"]).cardType).toBe("UNCLASSIFIED");
  });

  it("uses deterministic tie-breaking when regular types have equal scores", () => {
    const res = classifyCardFromTags(["MILF", "Brat", "Slut"]);
    expect(res.scores).toEqual({ MILF: 2, BRAT: 2, SLUT: 2 });
    expect(res.cardType).toBe("MILF");
  });

  it("enforces regular 3-way type advantage and isolates CUMSLUT", () => {
    expect(hasTypeAdvantage("MILF", "SLUT")).toBe(true);
    expect(hasTypeAdvantage("SLUT", "BRAT")).toBe(true);
    expect(hasTypeAdvantage("BRAT", "MILF")).toBe(true);

    expect(hasTypeAdvantage("MILF", "CUMSLUT")).toBe(false);
    expect(hasTypeAdvantage("CUMSLUT", "SLUT")).toBe(false);
    expect(hasTypeAdvantage("BRAT", "UNCLASSIFIED")).toBe(false);
  });

  it("matches all stat-comparison +1 type advantage examples", () => {
    // 90 vs 90 with A advantage -> A wins 91 vs 90
    const ex1 = resolveTypeClash({
      playerType: "MILF",
      aiType: "SLUT",
      playerBaseStat: 90,
      aiBaseStat: 90,
    });
    expect(ex1.playerFinalStat).toBe(91);
    expect(ex1.aiFinalStat).toBe(90);
    expect(ex1.winner).toBe("player");
    expect(ex1.applyDebuffToAi).toBe(true);

    // 89 vs 90 with A advantage -> Tie 90 vs 90
    const ex2 = resolveTypeClash({
      playerType: "MILF",
      aiType: "SLUT",
      playerBaseStat: 89,
      aiBaseStat: 90,
    });
    expect(ex2.playerFinalStat).toBe(90);
    expect(ex2.aiFinalStat).toBe(90);
    expect(ex2.winner).toBe("draw");

    // 88 vs 90 with no advantage -> B wins
    const ex3 = resolveTypeClash({
      playerType: "MILF",
      aiType: "MILF",
      playerBaseStat: 88,
      aiBaseStat: 90,
    });
    expect(ex3.winner).toBe("ai");

    // 88 vs 90 with B advantage -> B wins 91 vs 88
    const ex4 = resolveTypeClash({
      playerType: "SLUT",
      aiType: "MILF",
      playerBaseStat: 88,
      aiBaseStat: 90,
    });
    expect(ex4.playerFinalStat).toBe(88);
    expect(ex4.aiFinalStat).toBe(91);
    expect(ex4.winner).toBe("ai");
  });

  it("applies MILF 25% damage reduction, BRAT Backtalk, SLUT Overdrive, and CUMSLUT debuff immunity", () => {
    expect(applyTypeDamageReduction(4, "MILF")).toBe(3);
    expect(applyTypeDamageReduction(4, "SLUT")).toBe(4);

    // BRAT Backtalk (+1) when off cooldown vs on cooldown
    const bratActive = resolveTypeClash({
      playerType: "BRAT",
      aiType: "BRAT",
      playerBaseStat: 80,
      aiBaseStat: 80,
      playerUseAbility: true,
      playerAbilityOnCooldown: false,
    });
    expect(bratActive.playerFinalStat).toBe(81);
    expect(bratActive.playerAbilityUsed).toBe("Backtalk (+1)");

    const bratCooldown = resolveTypeClash({
      playerType: "BRAT",
      aiType: "BRAT",
      playerBaseStat: 80,
      aiBaseStat: 80,
      playerUseAbility: true,
      playerAbilityOnCooldown: true,
    });
    expect(bratCooldown.playerFinalStat).toBe(80);
    expect(bratCooldown.playerAbilityUsed).toBeNull();

    // SLUT Overdrive (+10%)
    const slutActive = resolveTypeClash({
      playerType: "SLUT",
      aiType: "SLUT",
      playerBaseStat: 80,
      aiBaseStat: 80,
      playerUseAbility: true,
      playerAbilityOnCooldown: false,
    });
    expect(slutActive.playerFinalStat).toBe(88);
    expect(slutActive.playerAbilityUsed).toBe("Overdrive (+10%)");

    // CUMSLUT ignores 15% debuff
    const cumslutImmune = resolveTypeClash({
      playerType: "CUMSLUT",
      aiType: "MILF",
      playerBaseStat: 80,
      aiBaseStat: 80,
      playerDebuffedPct: 0.15,
    });
    expect(cumslutImmune.playerFinalStat).toBe(80);
  });
});
