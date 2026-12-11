import {
  GangAbilityId,
  GangMatchEnemy,
  GangMatchEvent,
  GangMatchProjectile,
  GangMatchUnit,
  IGangEnemy,
  IGangMatch,
  IGangStage,
} from "./gang.model.js";

export const TICK_DT = 0.1; // 100ms fixed simulation timestep
export const MAX_CATCHUP_SECONDS = 15; // prevents huge catchup spikes after server sleep

export interface AbilityDefinition {
  id: GangAbilityId;
  name: string;
  description: string;
  duration: number;
  cooldown: number;
  energyCost: number;
}

export const GANG_ABILITIES: Record<GangAbilityId, AbilityDefinition> = {
  rapid_fire: {
    id: "rapid_fire",
    name: "Rapid Fire",
    description: "Doubles attack speed for 4s.",
    duration: 4,
    cooldown: 9,
    energyCost: 25,
  },
  explosive_shot: {
    id: "explosive_shot",
    name: "Explosive Shot",
    description: "Fires a blast round dealing AoE damage in 1.6 cols.",
    duration: 0,
    cooldown: 10,
    energyCost: 30,
  },
  freeze: {
    id: "freeze",
    name: "Cryo Lock",
    description: "Freezes enemies in the lane for 2.5s.",
    duration: 2.5,
    cooldown: 12,
    energyCost: 30,
  },
  poison: {
    id: "poison",
    name: "Venom Round",
    description: "Inflicts poison DoT for 5s on lane enemies.",
    duration: 5,
    cooldown: 10,
    energyCost: 25,
  },
  healing_aura: {
    id: "healing_aura",
    name: "Healing Aura",
    description: "Restores 35% HP to allies in this & adjacent lanes (+5 Base HP).",
    duration: 0,
    cooldown: 10,
    energyCost: 25,
  },
  energy_boost: {
    id: "energy_boost",
    name: "Energy Surge",
    description: "Immediately grants +60 Deployment Energy.",
    duration: 0,
    cooldown: 12,
    energyCost: 0,
  },
  shield: {
    id: "shield",
    name: "Aegis Shield",
    description: "Reduces incoming damage by 60% for 5s.",
    duration: 5,
    cooldown: 11,
    energyCost: 25,
  },
  piercing_shot: {
    id: "piercing_shot",
    name: "Piercing Volley",
    description: "Fires a piercing shot through all enemies in the lane.",
    duration: 0,
    cooldown: 10,
    energyCost: 30,
  },
  lane_strike: {
    id: "lane_strike",
    name: "Lane Strike",
    description: "Calls a heavy strike hitting every enemy in the lane.",
    duration: 0,
    cooldown: 14,
    energyCost: 35,
  },
  knockback: {
    id: "knockback",
    name: "Shock Knockback",
    description: "Pushes nearby lane enemies back by 1.4 columns.",
    duration: 0,
    cooldown: 9,
    energyCost: 20,
  },
  critical_strike: {
    id: "critical_strike",
    name: "Critical Execution",
    description: "Deals 2.5x damage to the priority enemy in range.",
    duration: 0,
    cooldown: 9,
    energyCost: 25,
  },
};

function pushEvent(
  match: Pick<IGangMatch, "recentEvents" | "simTime">,
  event: Omit<GangMatchEvent, "id" | "ttl">
): void {
  match.recentEvents.push({
    ...event,
    id: `ev-${Math.round(match.simTime * 1000)}-${match.recentEvents.length}`,
    ttl: 1.4,
  });
  if (match.recentEvents.length > 24) {
    match.recentEvents.splice(0, match.recentEvents.length - 24);
  }
}

function selectTargetEnemy(
  unit: GangMatchUnit,
  enemies: GangMatchEnemy[]
): GangMatchEnemy | undefined {
  const inRange = enemies.filter(
    (e) =>
      e.hp > 0 &&
      e.lane === unit.lane &&
      e.x >= unit.col - 0.35 &&
      e.x - unit.col <= unit.attackRange
  );
  if (inRange.length === 0) return undefined;

  switch (unit.targetingBehavior) {
    case "lowest_hp":
      return [...inRange].sort((a, b) => a.hp - b.hp)[0];
    case "highest_hp":
      return [...inRange].sort((a, b) => b.hp - a.hp)[0];
    case "backline":
      return [...inRange].sort((a, b) => b.x - a.x)[0];
    case "nearest":
    case "lane_all":
    default:
      return [...inRange].sort((a, b) => a.x - b.x)[0];
  }
}

function applyDamageToEnemy(
  match: Pick<IGangMatch, "recentEvents" | "simTime" | "damageDealt" | "enemiesDefeated" | "energy" | "maxEnergy">,
  enemy: GangMatchEnemy,
  rawDamage: number,
  ignoreArmor = false
): number {
  if (enemy.hp <= 0) return 0;
  const armorFactor = ignoreArmor ? 1 : 1 - Math.max(0, Math.min(0.8, enemy.armor));
  const dmg = Math.max(1, Math.round(rawDamage * armorFactor));
  enemy.hp = Math.max(0, enemy.hp - dmg);
  enemy.hitTimer = 0.25;
  enemy.animState = "hit";
  match.damageDealt += dmg;

  pushEvent(match, {
    type: "damage",
    lane: enemy.lane,
    x: enemy.x,
    text: `-${dmg}`,
  });

  if (enemy.hp <= 0) {
    match.enemiesDefeated += 1;
    match.energy = Math.min(match.maxEnergy, match.energy + enemy.rewardValue);
    pushEvent(match, {
      type: "kill",
      lane: enemy.lane,
      x: enemy.x,
      text: `+${enemy.rewardValue}E`,
    });
  }
  return dmg;
}

export function stepGangMatchTick(
  match: Pick<
    IGangMatch,
    | "status"
    | "energy"
    | "maxEnergy"
    | "energyRegenPerSec"
    | "baseHealth"
    | "maxBaseHealth"
    | "currentWave"
    | "totalWaves"
    | "prepTimer"
    | "waveElapsed"
    | "spawnCursor"
    | "waveBannerTimer"
    | "simTime"
    | "cardCooldowns"
    | "friendlyUnits"
    | "enemies"
    | "projectiles"
    | "recentEvents"
    | "enemiesDefeated"
    | "damageDealt"
  >,
  stage: Pick<IGangStage, "waves" | "specialTiles">,
  enemyCatalog: Map<string, Pick<IGangEnemy, "enemyId" | "name" | "archetype" | "maxHp" | "damage" | "moveSpeed" | "attackSpeed" | "attackRange" | "armor" | "baseDamage" | "rewardValue" | "targeting" | "animations">>,
  dt = TICK_DT
): void {
  if (
    match.status === "paused" ||
    match.status === "victory" ||
    match.status === "defeat" ||
    match.status === "abandoned"
  ) {
    return;
  }

  match.simTime = Number((match.simTime + dt).toFixed(3));
  match.waveBannerTimer = Math.max(0, match.waveBannerTimer - dt);

  // Decay visual event TTLs
  for (const ev of match.recentEvents) {
    ev.ttl -= dt;
  }
  match.recentEvents = match.recentEvents.filter((ev) => ev.ttl > 0);

  // 1. Energy regeneration (including energy_pad special tiles)
  let bonusRegen = 0;
  for (const unit of match.friendlyUnits) {
    if (unit.hp <= 0 || unit.disabledTimer > 0) continue;
    const onEnergyPad = stage.specialTiles?.some(
      (t) => t.lane === unit.lane && t.col === unit.col && t.effect === "energy_pad"
    );
    if (onEnergyPad) bonusRegen += 2.5;
    if (unit.category === "Support") bonusRegen += 1.5;
  }
  match.energy = Math.min(
    match.maxEnergy,
    Number((match.energy + (match.energyRegenPerSec + bonusRegen) * dt).toFixed(2))
  );

  // 2. Tick card cooldowns
  for (const [cardId, cd] of match.cardCooldowns.entries()) {
    const next = cd - dt;
    if (next <= 0) match.cardCooldowns.delete(cardId);
    else match.cardCooldowns.set(cardId, Number(next.toFixed(2)));
  }

  // 3. Preparation countdown
  if (match.status === "preparing") {
    match.prepTimer = Math.max(0, Number((match.prepTimer - dt).toFixed(2)));
    if (match.prepTimer <= 0) {
      match.status = "active";
      match.waveBannerTimer = 2.0;
      pushEvent(match, {
        type: "wave",
        lane: 2,
        x: 4.5,
        text: `WAVE 1/${match.totalWaves}`,
      });
    }
    return;
  }

  // 4. Wave spawning
  const wave = stage.waves[match.currentWave - 1];
  if (wave) {
    match.waveElapsed = Number((match.waveElapsed + dt).toFixed(3));
    while (
      match.spawnCursor < wave.spawns.length &&
      match.waveElapsed >= wave.spawns[match.spawnCursor].delay
    ) {
      const sp = wave.spawns[match.spawnCursor];
      const tpl = enemyCatalog.get(sp.enemyId);
      if (tpl) {
        const mult = wave.difficultyMultiplier || 1;
        const maxHp = Math.max(10, Math.round(tpl.maxHp * mult));
        match.enemies.push({
          instanceId: `en-${Math.round(match.simTime * 100)}-${match.spawnCursor}-${match.enemies.length}`,
          enemyId: tpl.enemyId,
          name: tpl.name,
          archetype: tpl.archetype,
          lane: sp.lane,
          x: 8.9,
          hp: maxHp,
          maxHp,
          damage: Math.max(1, Math.round(tpl.damage * mult)),
          moveSpeed: tpl.moveSpeed,
          attackSpeed: tpl.attackSpeed,
          attackRange: tpl.attackRange,
          armor: tpl.armor,
          baseDamage: tpl.baseDamage,
          rewardValue: tpl.rewardValue,
          targeting: tpl.targeting,
          attackTimer: 0.4,
          specialTimer: 5.0,
          slowTimer: 0,
          stunTimer: 0,
          poisonTimer: 0,
          poisonDps: 0,
          hitTimer: 0,
          animState: "walk",
          animations: {
            walk: tpl.animations.walk,
            attack: tpl.animations.attack,
            hit: tpl.animations.hit,
            special: tpl.animations.special,
          },
        });
      }
      match.spawnCursor += 1;
    }
  }

  // 5. Friendly units targeting & attacks
  for (const unit of match.friendlyUnits) {
    if (unit.hp <= 0) continue;

    unit.abilityTimer = Math.max(0, unit.abilityTimer - dt);
    unit.rapidFireTimer = Math.max(0, unit.rapidFireTimer - dt);
    unit.shieldTimer = Math.max(0, unit.shieldTimer - dt);
    unit.disabledTimer = Math.max(0, unit.disabledTimer - dt);
    unit.animTimer = Math.max(0, unit.animTimer - dt);
    if (unit.animTimer <= 0) unit.animState = "idle";

    if (unit.disabledTimer > 0) continue;

    const effectiveAtkSpeed = unit.rapidFireTimer > 0 ? unit.attackSpeed * 2 : unit.attackSpeed;
    unit.attackTimer -= dt * (effectiveAtkSpeed / Math.max(0.1, unit.attackSpeed));
    if (unit.attackTimer > 0) continue;

    // Passive support heal tick
    if (unit.category === "Support") {
      const injured = match.friendlyUnits
        .filter((u) => u.hp > 0 && u.hp < u.maxHp && Math.abs(u.lane - unit.lane) <= 1)
        .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
      if (injured) {
        const healAmt = Math.max(8, Math.round(unit.maxHp * 0.08));
        injured.hp = Math.min(injured.maxHp, injured.hp + healAmt);
        pushEvent(match, {
          type: "heal",
          lane: injured.lane,
          x: injured.col,
          text: `+${healAmt}`,
        });
      }
    }

    const target = selectTargetEnemy(unit, match.enemies);
    if (!target) continue;

    unit.attackTimer = 1 / Math.max(0.1, effectiveAtkSpeed);
    unit.animState = "attack";
    unit.animTimer = 0.35;

    const dmgBoostTile = stage.specialTiles?.some(
      (t) => t.lane === unit.lane && t.col === unit.col && t.effect === "damage_boost"
    );
    const atkDamage = Math.round(unit.damage * (dmgBoostTile ? 1.25 : 1));

    if (unit.targetingBehavior === "lane_all") {
      const laneTargets = match.enemies.filter(
        (e) =>
          e.hp > 0 &&
          e.lane === unit.lane &&
          e.x >= unit.col - 0.35 &&
          e.x - unit.col <= unit.attackRange
      );
      for (const lt of laneTargets) {
        applyDamageToEnemy(match, lt, Math.round(atkDamage * 0.75), true);
      }
    } else if (unit.attackRange <= 1.5) {
      // Melee strike
      applyDamageToEnemy(match, target, atkDamage, false);
    } else {
      // Ranged projectile
      match.projectiles.push({
        id: `pr-${Math.round(match.simTime * 1000)}-${match.projectiles.length}`,
        lane: unit.lane,
        x: unit.col + 0.35,
        speed: 6.8,
        damage: atkDamage,
        piercing: unit.category === "Specialist",
        explosiveRadius: 0,
        hitEnemyIds: [],
        applyFreezeSec: unit.category === "Control" ? 0.6 : undefined,
        color:
          unit.category === "Control"
            ? "#38bdf8"
            : unit.category === "Specialist"
            ? "#e879f9"
            : "#fbbf24",
      });
    }
  }

  // 6. Projectile movement & collision
  const nextProjectiles: GangMatchProjectile[] = [];
  for (const proj of match.projectiles) {
    proj.x += proj.speed * dt;
    const hitTargets = match.enemies
      .filter(
        (e) =>
          e.hp > 0 &&
          e.lane === proj.lane &&
          !proj.hitEnemyIds.includes(e.instanceId) &&
          Math.abs(e.x - proj.x) <= 0.38
      )
      .sort((a, b) => a.x - b.x);

    let consumed = false;
    for (const enemy of hitTargets) {
      proj.hitEnemyIds.push(enemy.instanceId);
      applyDamageToEnemy(match, enemy, proj.damage, proj.piercing || proj.explosiveRadius > 0);

      if (proj.applyFreezeSec) {
        enemy.slowTimer = Math.max(enemy.slowTimer, proj.applyFreezeSec);
      }
      if (proj.applyPoisonSec) {
        enemy.poisonTimer = Math.max(enemy.poisonTimer, proj.applyPoisonSec);
        enemy.poisonDps = Math.max(enemy.poisonDps, 12);
      }
      if (proj.applyKnockback) {
        enemy.x = Math.min(8.9, enemy.x + proj.applyKnockback);
      }
      if (proj.explosiveRadius > 0) {
        for (const aoeEnemy of match.enemies) {
          if (
            aoeEnemy.hp > 0 &&
            aoeEnemy.instanceId !== enemy.instanceId &&
            Math.abs(aoeEnemy.lane - enemy.lane) <= 1 &&
            Math.abs(aoeEnemy.x - enemy.x) <= proj.explosiveRadius
          ) {
            applyDamageToEnemy(match, aoeEnemy, Math.round(proj.damage * 0.65), true);
          }
        }
      }

      if (!proj.piercing) {
        consumed = true;
        break;
      }
    }

    if (!consumed && proj.x <= 9.2) {
      nextProjectiles.push(proj);
    }
  }
  match.projectiles = nextProjectiles;

  // 7. Enemy status effects, movement & attacks
  for (const enemy of match.enemies) {
    if (enemy.hp <= 0) continue;

    enemy.hitTimer = Math.max(0, enemy.hitTimer - dt);
    enemy.slowTimer = Math.max(0, enemy.slowTimer - dt);
    enemy.stunTimer = Math.max(0, enemy.stunTimer - dt);
    enemy.attackTimer = Math.max(0, enemy.attackTimer - dt);

    // Poison DoT
    if (enemy.poisonTimer > 0) {
      enemy.poisonTimer = Math.max(0, enemy.poisonTimer - dt);
      const dot = Math.max(1, Math.round(enemy.poisonDps * dt));
      enemy.hp = Math.max(0, enemy.hp - dot);
      if (enemy.hp <= 0) {
        match.enemiesDefeated += 1;
        match.energy = Math.min(match.maxEnergy, match.energy + enemy.rewardValue);
        continue;
      }
    }

    if (enemy.stunTimer > 0) {
      enemy.animState = "hit";
      continue;
    }

    // Boss special shockwave
    if (enemy.archetype === "boss") {
      enemy.specialTimer -= dt;
      if (enemy.specialTimer <= 0) {
        enemy.specialTimer = enemy.hp < enemy.maxHp * 0.5 ? 4.0 : 6.0;
        const nearbyUnits = match.friendlyUnits.filter(
          (u) => u.hp > 0 && Math.abs(u.lane - enemy.lane) <= 1 && Math.abs(u.col - enemy.x) <= 2.0
        );
        for (const u of nearbyUnits) {
          const shieldMult = u.shieldTimer > 0 ? 0.4 : 1;
          const dmg = Math.max(1, Math.round(enemy.damage * 0.7 * shieldMult));
          u.hp = Math.max(0, u.hp - dmg);
        }
        if (nearbyUnits.length > 0) {
          pushEvent(match, {
            type: "ability",
            lane: enemy.lane,
            x: enemy.x,
            text: "BOSS SLAM!",
          });
        }
      }
    }

    // Find target friendly unit in lane within attackRange
    const laneUnits = match.friendlyUnits.filter(
      (u) => u.hp > 0 && u.lane === enemy.lane && u.col <= enemy.x + 0.35
    );
    let targetUnit: GangMatchUnit | undefined;
    if (enemy.targeting === "support_priority") {
      targetUnit = laneUnits
        .filter((u) => enemy.x - u.col <= enemy.attackRange)
        .sort((a, b) => (a.category === "Support" ? -1 : 1) - (b.category === "Support" ? -1 : 1) || b.col - a.col)[0];
    } else {
      targetUnit = laneUnits
        .filter((u) => enemy.x - u.col <= enemy.attackRange)
        .sort((a, b) => b.col - a.col)[0];
    }

    if (targetUnit) {
      enemy.animState = "attack";
      if (enemy.attackTimer <= 0) {
        enemy.attackTimer = 1 / Math.max(0.1, enemy.attackSpeed);
        const shieldMult = targetUnit.shieldTimer > 0 ? 0.4 : 1;
        const dmg = Math.max(1, Math.round(enemy.damage * shieldMult));
        targetUnit.hp = Math.max(0, targetUnit.hp - dmg);

        if (enemy.archetype === "saboteur") {
          targetUnit.disabledTimer = Math.max(targetUnit.disabledTimer, 2.5);
        }
      }
    } else {
      enemy.animState = enemy.hitTimer > 0 ? "hit" : "walk";
      const slowMult = enemy.slowTimer > 0 ? 0.5 : 1.0;
      const rageMult =
        enemy.archetype === "elite_gang_member" && enemy.hp < enemy.maxHp * 0.5 ? 1.35 : 1.0;
      enemy.x = Math.max(0, Number((enemy.x - enemy.moveSpeed * slowMult * rageMult * dt).toFixed(3)));
    }

    // 8. Check base breach
    if (enemy.x <= 0.15) {
      match.baseHealth = Math.max(0, match.baseHealth - enemy.baseDamage);
      pushEvent(match, {
        type: "breach",
        lane: enemy.lane,
        x: 0.2,
        text: `BASE -${enemy.baseDamage}`,
      });
      enemy.hp = 0; // consumed on breach
    }
  }

  // 9. Remove dead units & enemies
  match.friendlyUnits = match.friendlyUnits.filter((u) => u.hp > 0);
  match.enemies = match.enemies.filter((e) => e.hp > 0);

  // 10. Defeat check
  if (match.baseHealth <= 0) {
    match.baseHealth = 0;
    match.status = "defeat";
    return;
  }

  // 11. Wave completion / Victory check
  const allSpawned = !wave || match.spawnCursor >= wave.spawns.length;
  if (allSpawned && match.enemies.length === 0) {
    if (match.currentWave >= match.totalWaves) {
      match.status = "victory";
    } else {
      const bonus = wave?.completionEnergyBonus ?? 25;
      match.energy = Math.min(match.maxEnergy, match.energy + bonus);
      match.currentWave += 1;
      match.waveElapsed = 0;
      match.spawnCursor = 0;
      match.waveBannerTimer = 2.0;
      pushEvent(match, {
        type: "wave",
        lane: 2,
        x: 4.5,
        text: `WAVE ${match.currentWave}/${match.totalWaves}`,
      });
    }
  }
}

export function advanceGangMatchToNow(
  match: IGangMatch,
  stage: IGangStage,
  enemyCatalog: Map<string, IGangEnemy>,
  now = new Date()
): number {
  if (
    match.status === "paused" ||
    match.status === "victory" ||
    match.status === "defeat" ||
    match.status === "abandoned"
  ) {
    match.lastTickAt = now;
    return 0;
  }

  const rawElapsedSec = Math.max(0, (now.getTime() - match.lastTickAt.getTime()) / 1000);
  const effectiveSec = Math.min(MAX_CATCHUP_SECONDS, rawElapsedSec) * (match.speedMultiplier || 1);
  const ticks = Math.floor(effectiveSec / TICK_DT);
  if (ticks <= 0) return 0;

  for (let i = 0; i < ticks; i++) {
    stepGangMatchTick(match, stage, enemyCatalog, TICK_DT);
    const st = match.status as string;
    if (st === "victory" || st === "defeat") break;
  }

  const consumedWallSec = (ticks * TICK_DT) / (match.speedMultiplier || 1);
  match.lastTickAt = new Date(match.lastTickAt.getTime() + consumedWallSec * 1000);
  return ticks;
}

export function activateUnitAbility(
  match: Pick<
    IGangMatch,
    "status" | "energy" | "maxEnergy" | "baseHealth" | "maxBaseHealth" | "friendlyUnits" | "enemies" | "projectiles" | "recentEvents" | "simTime" | "damageDealt" | "enemiesDefeated"
  >,
  unitId: string
): { ok: boolean; error?: string } {
  if (match.status !== "active" && match.status !== "preparing") {
    return { ok: false, error: "Match is not active" };
  }
  const unit = match.friendlyUnits.find((u) => u.unitId === unitId && u.hp > 0);
  if (!unit) return { ok: false, error: "Unit not found on battlefield" };
  if (unit.disabledTimer > 0) return { ok: false, error: "Unit is temporarily disabled" };
  if (unit.abilityTimer > 0) {
    return { ok: false, error: `Ability on cooldown (${unit.abilityTimer.toFixed(1)}s)` };
  }
  if (match.energy < unit.abilityCost) {
    return { ok: false, error: `Need ${unit.abilityCost} Energy` };
  }

  match.energy -= unit.abilityCost;
  unit.abilityTimer = unit.abilityCooldown;
  unit.animState = "attack";
  unit.animTimer = 0.45;

  const def = GANG_ABILITIES[unit.abilityId];
  pushEvent(match, {
    type: "ability",
    lane: unit.lane,
    x: unit.col,
    text: def?.name ?? unit.abilityId,
  });

  switch (unit.abilityId) {
    case "rapid_fire":
      unit.rapidFireTimer = 4.0;
      break;
    case "shield":
      unit.shieldTimer = 5.0;
      break;
    case "energy_boost":
      match.energy = Math.min(match.maxEnergy, match.energy + 60);
      break;
    case "healing_aura":
      for (const ally of match.friendlyUnits) {
        if (ally.hp > 0 && Math.abs(ally.lane - unit.lane) <= 1) {
          ally.hp = Math.min(ally.maxHp, ally.hp + Math.round(ally.maxHp * 0.35));
        }
      }
      match.baseHealth = Math.min(match.maxBaseHealth, match.baseHealth + 5);
      break;
    case "freeze":
      for (const e of match.enemies) {
        if (e.hp > 0 && e.lane === unit.lane) {
          e.stunTimer = Math.max(e.stunTimer, 2.5);
        }
      }
      break;
    case "poison":
      for (const e of match.enemies) {
        if (e.hp > 0 && e.lane === unit.lane) {
          e.poisonTimer = Math.max(e.poisonTimer, 5.0);
          e.poisonDps = Math.max(e.poisonDps, 14);
        }
      }
      break;
    case "knockback":
      for (const e of match.enemies) {
        if (e.hp > 0 && e.lane === unit.lane && e.x >= unit.col - 0.5) {
          e.x = Math.min(8.9, e.x + 1.4);
          applyDamageToEnemy(match, e, Math.round(unit.damage * 0.8), true);
        }
      }
      break;
    case "explosive_shot":
      match.projectiles.push({
        id: `ab-exp-${Math.round(match.simTime * 1000)}`,
        lane: unit.lane,
        x: unit.col + 0.35,
        speed: 6.5,
        damage: Math.round(unit.damage * 2.0),
        piercing: false,
        explosiveRadius: 1.6,
        hitEnemyIds: [],
        color: "#f97316",
      });
      break;
    case "piercing_shot":
      match.projectiles.push({
        id: `ab-prc-${Math.round(match.simTime * 1000)}`,
        lane: unit.lane,
        x: unit.col + 0.35,
        speed: 8.0,
        damage: Math.round(unit.damage * 1.8),
        piercing: true,
        explosiveRadius: 0,
        hitEnemyIds: [],
        color: "#e879f9",
      });
      break;
    case "lane_strike":
      for (const e of match.enemies) {
        if (e.hp > 0 && e.lane === unit.lane) {
          applyDamageToEnemy(match, e, Math.round(unit.damage * 2.2), true);
        }
      }
      break;
    case "critical_strike": {
      const target = selectTargetEnemy(unit, match.enemies);
      if (target) {
        applyDamageToEnemy(match, target, Math.round(unit.damage * 2.5), true);
      }
      break;
    }
  }

  return { ok: true };
}
