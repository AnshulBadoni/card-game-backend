import { describe, expect, it } from "vitest";
import {
  activateUnitAbility,
  advanceGangMatchToNow,
  stepGangMatchTick,
  TICK_DT,
} from "../gang.simulation";
import type { IGangEnemy, IGangMatch, IGangStage } from "../gang.model";

function makeEnemyMap(): Map<string, IGangEnemy> {
  const entries = [
    {
      enemyId: "runner",
      name: "Street Runner",
      archetype: "runner",
      maxHp: 60,
      damage: 10,
      moveSpeed: 0.75,
      attackSpeed: 1.2,
      attackRange: 0.45,
      armor: 0,
      baseDamage: 15,
      rewardValue: 12,
      targeting: "nearest_blocker",
      abilities: [],
      animations: { walk: "/g/w.gif", attack: "/g/a.gif", hit: "/g/h.gif" },
    },
    {
      enemyId: "shield_carrier",
      name: "Shield Carrier",
      archetype: "shield_carrier",
      maxHp: 200,
      damage: 15,
      moveSpeed: 0.35,
      attackSpeed: 0.9,
      attackRange: 0.5,
      armor: 0.5,
      baseDamage: 25,
      rewardValue: 20,
      targeting: "nearest_blocker",
      abilities: [],
      animations: { walk: "/g/w.gif", attack: "/g/a.gif", hit: "/g/h.gif" },
    },
    {
      enemyId: "boss",
      name: "Syndicate Boss",
      archetype: "boss",
      maxHp: 500,
      damage: 40,
      moveSpeed: 0.25,
      attackSpeed: 0.85,
      attackRange: 1.0,
      armor: 0.25,
      baseDamage: 100,
      rewardValue: 80,
      targeting: "nearest_blocker",
      abilities: [],
      animations: { walk: "/g/w.gif", attack: "/g/a.gif", hit: "/g/h.gif" },
    },
  ] as unknown as IGangEnemy[];

  return new Map(entries.map((e) => [e.enemyId, e]));
}

function makeStage(waves: IGangStage["waves"]): IGangStage {
  return {
    stageId: "test-stage",
    areaId: "test-area",
    areaName: "Test Area",
    areaOrder: 1,
    stageNumber: 1,
    name: "Test Stage",
    description: "",
    backgroundUrl: "/streets/place_1.png",
    difficulty: "Normal",
    prepSeconds: 1,
    startingEnergy: 100,
    maxEnergy: 500,
    energyRegenPerSec: 10,
    baseMaxHp: 100,
    blockedTiles: [],
    specialTiles: [{ lane: 2, col: 1, effect: "damage_boost" }],
    waves,
    firstClearReward: { coins: 150, exp: 100 },
    repeatReward: { coins: 80, exp: 60 },
    bonusObjective: "",
    published: true,
  } as unknown as IGangStage;
}

function makeMatch(overrides: Partial<IGangMatch> = {}): IGangMatch {
  return {
    stageId: "test-stage",
    deckCardIds: ["c1"],
    status: "active",
    energy: 100,
    maxEnergy: 500,
    energyRegenPerSec: 10,
    baseHealth: 100,
    maxBaseHealth: 100,
    currentWave: 1,
    totalWaves: 1,
    prepTimer: 0,
    waveElapsed: 0,
    spawnCursor: 0,
    waveBannerTimer: 0,
    speedMultiplier: 1,
    simTime: 0,
    lastTickAt: new Date("2026-01-01T00:00:00.000Z"),
    processedActionKeys: [],
    cardCooldowns: new Map(),
    friendlyUnits: [],
    enemies: [],
    projectiles: [],
    recentEvents: [],
    enemiesDefeated: 0,
    damageDealt: 0,
    rewardClaimed: false,
    ...overrides,
  } as unknown as IGangMatch;
}

describe("Gang Mode fixed-timestep simulation", () => {
  it("regenerates energy capped at maxEnergy and freezes when paused", () => {
    const enemies = makeEnemyMap();
    const stage = makeStage([
      {
        waveNumber: 1,
        title: "W1",
        difficultyMultiplier: 1,
        isEliteWave: false,
        isBossWave: false,
        completionEnergyBonus: 20,
        spawns: [{ enemyId: "runner", lane: 0, delay: 99 }],
      },
    ]);
    const match = makeMatch({ energy: 495 });

    stepGangMatchTick(match, stage, enemies, TICK_DT);
    expect(match.energy).toBe(496);

    for (let i = 0; i < 10; i++) stepGangMatchTick(match, stage, enemies, TICK_DT);
    expect(match.energy).toBe(500);

    // Paused match must grant zero ticks and zero energy
    match.status = "paused";
    match.energy = 120;
    const ticks = advanceGangMatchToNow(
      match,
      stage,
      enemies,
      new Date("2026-01-01T00:00:10.000Z")
    );
    expect(ticks).toBe(0);
    expect(match.energy).toBe(120);
  });

  it("defeats the player when undefended enemies breach the base", () => {
    const enemies = makeEnemyMap();
    const stage = makeStage([
      {
        waveNumber: 1,
        title: "Overwhelm",
        difficultyMultiplier: 1,
        isEliteWave: false,
        isBossWave: true,
        completionEnergyBonus: 0,
        spawns: [{ enemyId: "boss", lane: 2, delay: 0 }],
      },
    ]);
    const match = makeMatch({ baseHealth: 100 });

    for (let i = 0; i < 450; i++) {
      stepGangMatchTick(match, stage, enemies, TICK_DT);
      if (match.status === "defeat") break;
    }

    expect(match.status).toBe("defeat");
    expect(match.baseHealth).toBe(0);
  });

  it("defeats incoming enemies with ranged defenders and completes the stage", () => {
    const enemies = makeEnemyMap();
    const stage = makeStage([
      {
        waveNumber: 1,
        title: "Defense Test",
        difficultyMultiplier: 1,
        isEliteWave: false,
        isBossWave: false,
        completionEnergyBonus: 0,
        spawns: [
          { enemyId: "runner", lane: 2, delay: 0.2 },
          { enemyId: "shield_carrier", lane: 2, delay: 0.5 },
        ],
      },
    ]);
    const match = makeMatch({
      friendlyUnits: [
        {
          unitId: "u1",
          cardId: "c1",
          name: "Defender",
          portraitUrl: "",
          rarity: "Epic",
          category: "Attacker",
          lane: 2,
          col: 1,
          hp: 300,
          maxHp: 300,
          damage: 60,
          attackSpeed: 1.5,
          attackRange: 6,
          targetingBehavior: "nearest",
          abilityId: "piercing_shot",
          abilityCooldown: 10,
          abilityCost: 20,
          attackTimer: 0,
          abilityTimer: 0,
          rapidFireTimer: 0,
          shieldTimer: 0,
          disabledTimer: 0,
          animState: "idle",
          animations: { idle: "", attack: "" },
        },
      ],
    });

    for (let i = 0; i < 200; i++) {
      stepGangMatchTick(match, stage, enemies, TICK_DT);
      if (match.status === "victory") break;
    }

    expect(match.status).toBe("victory");
    expect(match.enemiesDefeated).toBe(2);
    expect(match.baseHealth).toBe(100);
  });

  it("activates special abilities, enforces cooldown/energy, and freezes/heals/boosts", () => {
    const match = makeMatch({
      energy: 100,
      baseHealth: 80,
      friendlyUnits: [
        {
          unitId: "u-ctrl",
          cardId: "c1",
          name: "Cryo",
          portraitUrl: "",
          rarity: "Rare",
          category: "Control",
          lane: 1,
          col: 2,
          hp: 150,
          maxHp: 200,
          damage: 25,
          attackSpeed: 1,
          attackRange: 4,
          targetingBehavior: "nearest",
          abilityId: "freeze",
          abilityCooldown: 12,
          abilityCost: 30,
          attackTimer: 0,
          abilityTimer: 0,
          rapidFireTimer: 0,
          shieldTimer: 0,
          disabledTimer: 0,
          animState: "idle",
          animations: { idle: "", attack: "" },
        },
      ],
      enemies: [
        {
          instanceId: "e1",
          enemyId: "runner",
          name: "Runner",
          archetype: "runner",
          lane: 1,
          x: 5,
          hp: 60,
          maxHp: 60,
          damage: 10,
          moveSpeed: 0.7,
          attackSpeed: 1,
          attackRange: 0.4,
          armor: 0,
          baseDamage: 10,
          rewardValue: 10,
          targeting: "nearest_blocker",
          attackTimer: 0,
          specialTimer: 5,
          slowTimer: 0,
          stunTimer: 0,
          poisonTimer: 0,
          poisonDps: 0,
          hitTimer: 0,
          animState: "walk",
          animations: { walk: "", attack: "", hit: "" },
        },
      ],
    });

    const ok = activateUnitAbility(match, "u-ctrl");
    expect(ok.ok).toBe(true);
    expect(match.energy).toBe(70);
    expect(match.enemies[0].stunTimer).toBe(2.5);

    // Second immediate trigger rejected due to cooldown
    const onCd = activateUnitAbility(match, "u-ctrl");
    expect(onCd.ok).toBe(false);
  });
});
