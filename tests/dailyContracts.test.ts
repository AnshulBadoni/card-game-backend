import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import http from "node:http";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { BotModel } from "../src/modules/bots/bot.model.js";
import { CardModel } from "../src/modules/cards/card.model.js";
import {
  claimContractReward,
  claimDailyBonus,
  getOrAssignDailyContracts,
  recordDailyContractEvents,
} from "../src/modules/daily-contracts/dailyContracts.service.js";
import { ObjectiveTemplateModel } from "../src/modules/daily-contracts/objectiveTemplate.model.js";
import { PlayerDailyContractModel } from "../src/modules/daily-contracts/playerDailyContract.model.js";
import { ensureObjectiveTemplatesSeeded } from "../src/modules/daily-contracts/seedTemplates.js";
import { EconomyTransactionModel } from "../src/modules/economy/transaction.model.js";
import { InventoryModel } from "../src/modules/inventory/inventory.model.js";
import { UserModel } from "../src/modules/users/user.model.js";

const TEST_MONGO_URI = "mongodb://127.0.0.1:27017/card_club_daily_contracts_test";

let server: http.Server;
let baseUrl = "";

async function apiReq(
  path: string,
  options: RequestInit & { token?: string } = {}
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const resp = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
  });
  const data = await resp.json().catch(() => ({}));
  return { status: resp.status, data };
}

function signToken(userId: string, role: "player" | "admin" = "player") {
  return jwt.sign({ userId, role }, env.jwtSecret, { expiresIn: "1h" });
}

describe("Daily Contracts System (Backend)", () => {
  before(async () => {
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    await ensureObjectiveTemplatesSeeded();

    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await PlayerDailyContractModel.deleteMany({});
    await EconomyTransactionModel.deleteMany({});
    await InventoryModel.deleteMany({});
    await UserModel.deleteMany({});
    await ObjectiveTemplateModel.updateMany({}, { $set: { active: true } });
  });

  it("1-4: assigns 3 contracts (1 easy, 1 medium, 1 hard), never rerolls on refresh, handles concurrent requests safely", async () => {
    const user = await UserModel.create({
      username: "player1",
      email: "p1@test.local",
      passwordHash: "hash",
      role: "player",
      coins: 100,
      exp: 100,
    });
    const token = signToken(user._id.toString());

    const results = await Promise.all([
      apiReq("/api/daily-contracts", { token }),
      apiReq("/api/daily-contracts", { token }),
      apiReq("/api/daily-contracts", { token }),
    ]);

    for (const r of results) {
      assert.equal(r.status, 200);
      assert.equal(r.data.assignment.contracts.length, 3);
      const diffs = r.data.assignment.contracts.map(
        (c: { difficulty: string }) => c.difficulty
      );
      assert.deepEqual(diffs.sort(), ["easy", "hard", "medium"]);
    }

    const firstIds = results[0].data.assignment.contracts.map(
      (c: { id: string }) => c.id
    );
    const secondIds = results[1].data.assignment.contracts.map(
      (c: { id: string }) => c.id
    );
    assert.deepEqual(firstIds, secondIds);

    const countInDb = await PlayerDailyContractModel.countDocuments({
      userId: user._id,
    });
    assert.equal(countInDb, 1);

    const refetch = await apiReq("/api/daily-contracts", { token });
    assert.deepEqual(
      refetch.data.assignment.contracts.map((c: { id: string }) => c.id),
      firstIds
    );
  });

  it("5: throws clear error when active templates for a difficulty are missing", async () => {
    const user = await UserModel.create({
      username: "player_missing",
      email: "pm@test.local",
      passwordHash: "hash",
      role: "player",
    });
    await ObjectiveTemplateModel.updateMany(
      { difficulty: "hard" },
      { $set: { active: false } }
    );

    await assert.rejects(
      () => getOrAssignDailyContracts(user._id.toString(), "2026-12-03"),
      /Insufficient active objective templates for difficulty: hard/
    );
  });

  it("6-9: tracks progress, unique cards, different battle modes, and prevents duplicate events", async () => {
    const user = await UserModel.create({
      username: "player2",
      email: "p2@test.local",
      passwordHash: "hash",
      role: "player",
    });
    const userId = user._id.toString();

    const uniqueCardTpl = await ObjectiveTemplateModel.findOne({
      slug: "medium-play-6-unique-cards",
    });
    const modeTpl = await ObjectiveTemplateModel.findOne({
      slug: "hard-win-2-different-modes",
    });
    const easyTpl = await ObjectiveTemplateModel.findOne({
      slug: "easy-play-5-cards",
    });
    assert.ok(uniqueCardTpl && modeTpl && easyTpl);

    await PlayerDailyContractModel.create({
      userId,
      date: "2026-12-03",
      contracts: [
        {
          templateId: easyTpl._id,
          type: easyTpl.type,
          difficulty: easyTpl.difficulty,
          title: easyTpl.title,
          description: easyTpl.description,
          target: easyTpl.target,
          progress: 0,
          reward: easyTpl.reward,
          completed: false,
          claimed: false,
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
        {
          templateId: uniqueCardTpl._id,
          type: uniqueCardTpl.type,
          difficulty: uniqueCardTpl.difficulty,
          title: uniqueCardTpl.title,
          description: uniqueCardTpl.description,
          target: uniqueCardTpl.target,
          progress: 0,
          reward: uniqueCardTpl.reward,
          conditions: uniqueCardTpl.conditions,
          completed: false,
          claimed: false,
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
        {
          templateId: modeTpl._id,
          type: modeTpl.type,
          difficulty: modeTpl.difficulty,
          title: modeTpl.title,
          description: modeTpl.description,
          target: modeTpl.target,
          progress: 0,
          reward: modeTpl.reward,
          conditions: modeTpl.conditions,
          completed: false,
          claimed: false,
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
      ],
      dailyBonus: {
        reward: { gold: 100, exp: 50 },
        unlocked: false,
        claimed: false,
        claimedAt: null,
      },
      processedEventKeys: [],
    });

    // Play same card twice + duplicate eventKey
    await recordDailyContractEvents(
      userId,
      [
        { eventKey: "ev-1", type: "CARD_PLAYED", cardId: "card-A" },
        { eventKey: "ev-1", type: "CARD_PLAYED", cardId: "card-A" }, // duplicate key ignored
        { eventKey: "ev-2", type: "CARD_PLAYED", cardId: "card-A" }, // same card again
        { eventKey: "ev-3", type: "CARD_PLAYED", cardId: "card-B" }, // different card
        { eventKey: "ev-m1", type: "BATTLE_MODE_WON", battleMode: "quick_duel" },
        { eventKey: "ev-m2", type: "BATTLE_MODE_WON", battleMode: "quick_duel" }, // same mode
        { eventKey: "ev-m3", type: "BATTLE_MODE_WON", battleMode: "team" }, // different mode
      ],
      "2026-12-03"
    );

    const updated = await PlayerDailyContractModel.findOne({
      userId,
      date: "2026-12-03",
    });
    assert.ok(updated);
    assert.equal(updated.contracts[0].progress, 3); // ev-1, ev-2, ev-3 (ev-1 deduped)
    assert.equal(updated.contracts[1].progress, 2); // card-A, card-B (unique)
    assert.equal(updated.contracts[2].progress, 2); // quick_duel, team (unique, completed!)
    assert.equal(updated.contracts[2].completed, true);
  });

  it("10-11: failed marketplace purchase does not count; battle retry does not double count", async () => {
    const user = await UserModel.create({
      username: "poor_player",
      email: "poor@test.local",
      passwordHash: "hash",
      role: "player",
      coins: 10, // insufficient
    });
    const token = signToken(user._id.toString());

    const card = await CardModel.create({
      name: "Test Card",
      series: "Test",
      year: 2024,
      countryCode: "US",
      rarity: "Common",
      overall: 80,
      price: 500,
      attributes: { face: 80, ass: 80, kink: 80, breasts: 80, nasty: 80, pop: 80 },
      active: true,
    });

    const buyTpl = await ObjectiveTemplateModel.findOne({
      slug: "easy-buy-1-card",
    });
    const medTpl = await ObjectiveTemplateModel.findOne({
      slug: "medium-win-2-battles",
    });
    const hardTpl = await ObjectiveTemplateModel.findOne({
      slug: "hard-win-3-battles",
    });
    assert.ok(buyTpl && medTpl && hardTpl);

    await PlayerDailyContractModel.create({
      userId: user._id,
      date: new Date().toISOString().slice(0, 10),
      contracts: [buyTpl, medTpl, hardTpl].map((t) => ({
        templateId: t._id,
        type: t.type,
        difficulty: t.difficulty,
        title: t.title,
        description: t.description,
        target: t.target,
        progress: 0,
        reward: t.reward,
        completed: false,
        claimed: false,
        metadata: { trackedCardIds: [], trackedModes: [] },
      })),
      dailyBonus: {
        reward: { gold: 100, exp: 50 },
        unlocked: false,
        claimed: false,
        claimedAt: null,
      },
      processedEventKeys: [],
    });

    const failBuy = await apiReq("/api/marketplace/buy", {
      method: "POST",
      token,
      body: JSON.stringify({ cardId: card._id.toString() }),
    });
    assert.equal(failBuy.status, 400);

    const afterFail = await apiReq("/api/daily-contracts", { token });
    assert.equal(afterFail.data.assignment.contracts[0].progress, 0);

    // Also verify battle retry idempotency: same eventKey applied twice counts once
    const todayDate = afterFail.data.assignment.date;
    await recordDailyContractEvents(
      user._id.toString(),
      [{ eventKey: "battle_won:b123", type: "BATTLE_WON" }],
      todayDate
    );
    await recordDailyContractEvents(
      user._id.toString(),
      [{ eventKey: "battle_won:b123", type: "BATTLE_WON" }],
      todayDate
    );
    const afterRetry = await apiReq("/api/daily-contracts", { token });
    assert.equal(afterRetry.data.assignment.contracts[1].progress, 1);
  });

  it("12-16: prevents claiming incomplete, allows claiming completed once, unlocks & claims daily bonus once", async () => {
    const user = await UserModel.create({
      username: "claimer",
      email: "claim@test.local",
      passwordHash: "hash",
      role: "player",
      coins: 100,
      exp: 90,
      level: 1,
    });
    const userId = user._id.toString();

    const easy = (await ObjectiveTemplateModel.findOne({ difficulty: "easy" }))!;
    const med = (await ObjectiveTemplateModel.findOne({ difficulty: "medium" }))!;
    const hard = (await ObjectiveTemplateModel.findOne({ difficulty: "hard" }))!;

    const doc = await PlayerDailyContractModel.create({
      userId,
      date: "2026-12-03",
      contracts: [
        {
          templateId: easy._id,
          type: easy.type,
          difficulty: "easy",
          title: easy.title,
          description: easy.description,
          target: 1,
          progress: 0,
          reward: { gold: 30, exp: 20 },
          completed: false,
          claimed: false,
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
        {
          templateId: med._id,
          type: med.type,
          difficulty: "medium",
          title: med.title,
          description: med.description,
          target: 1,
          progress: 1,
          reward: { gold: 50, exp: 35 },
          completed: true,
          claimed: false,
          completedAt: new Date(),
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
        {
          templateId: hard._id,
          type: hard.type,
          difficulty: "hard",
          title: hard.title,
          description: hard.description,
          target: 1,
          progress: 1,
          reward: { gold: 100, exp: 60 },
          completed: true,
          claimed: false,
          completedAt: new Date(),
          metadata: { trackedCardIds: [], trackedModes: [] },
        },
      ],
      dailyBonus: {
        reward: { gold: 100, exp: 50 },
        unlocked: false,
        claimed: false,
        claimedAt: null,
      },
      processedEventKeys: [],
    });

    const c0 = doc.contracts[0]._id.toString();
    const c1 = doc.contracts[1]._id.toString();
    const c2 = doc.contracts[2]._id.toString();

    // 12: incomplete claim fails
    await assert.rejects(
      () => claimContractReward(userId, c0, "2026-12-03"),
      /not completed yet/
    );

    // Bonus locked before all 3 claimed
    await assert.rejects(
      () => claimDailyBonus(userId, "2026-12-03"),
      /Claim all 3 daily contracts first/
    );

    // 13 & 14: claim completed contract & prevent duplicate claim
    const res1 = await claimContractReward(userId, c1, "2026-12-03");
    assert.equal(res1.user.coins, 150);
    assert.equal(res1.user.exp, 125);
    assert.equal(res1.assignment.dailyBonus.unlocked, false);

    await assert.rejects(
      () => claimContractReward(userId, c1, "2026-12-03"),
      /already claimed/
    );

    // Complete c0 and claim c0 + c2 -> unlocks daily bonus
    doc.contracts[0].progress = 1;
    doc.contracts[0].completed = true;
    await PlayerDailyContractModel.updateOne(
      { _id: doc._id, "contracts._id": doc.contracts[0]._id },
      { $set: { "contracts.$.progress": 1, "contracts.$.completed": true } }
    );

    await claimContractReward(userId, c0, "2026-12-03");
    const res2 = await claimContractReward(userId, c2, "2026-12-03");
    assert.equal(res2.assignment.dailyBonus.unlocked, true);

    // 15 & 16: claim daily bonus once & prevent duplicate bonus claim
    const bonusRes = await claimDailyBonus(userId, "2026-12-03");
    assert.equal(bonusRes.user.coins, 100 + 50 + 30 + 100 + 100);
    assert.equal(bonusRes.assignment.dailyBonus.claimed, true);

    await assert.rejects(
      () => claimDailyBonus(userId, "2026-12-03"),
      /already claimed/
    );
  });

  it("17-19: date rollover keeps history & blocks expired claims; user isolation; admin route protection", async () => {
    const userA = await UserModel.create({
      username: "userA",
      email: "a@test.local",
      passwordHash: "hash",
      role: "player",
    });
    const userB = await UserModel.create({
      username: "userB",
      email: "b@test.local",
      passwordHash: "hash",
      role: "player",
    });
    const admin = await UserModel.create({
      username: "adminUser",
      email: "adm@test.local",
      passwordHash: "hash",
      role: "admin",
    });

    const day1 = await getOrAssignDailyContracts(userA._id.toString(), "2026-12-02");
    const day2 = await getOrAssignDailyContracts(userA._id.toString(), "2026-12-03");
    assert.notEqual(day1._id.toString(), day2._id.toString());

    // Expired contract cannot be claimed on new date
    await PlayerDailyContractModel.updateOne(
      { _id: day1._id, "contracts._id": day1.contracts[0]._id },
      { $set: { "contracts.$.completed": true, "contracts.$.progress": 1 } }
    );
    await assert.rejects(
      () =>
        claimContractReward(
          userA._id.toString(),
          day1.contracts[0]._id.toString(),
          "2026-12-03"
        ),
      /expired contracts cannot be claimed/
    );

    // User isolation: userB cannot claim userA's contract
    await assert.rejects(
      () =>
        claimContractReward(
          userB._id.toString(),
          day1.contracts[0]._id.toString(),
          "2026-12-02"
        ),
      /not found/
    );

    // Admin route protection
    const playerToken = signToken(userA._id.toString(), "player");
    const adminToken = signToken(admin._id.toString(), "admin");

    const forbidden = await apiReq("/api/admin/daily-contracts/templates", {
      token: playerToken,
    });
    assert.equal(forbidden.status, 403);

    const allowed = await apiReq("/api/admin/daily-contracts/templates", {
      token: adminToken,
    });
    assert.equal(allowed.status, 200);
    assert.ok(allowed.data.templates.length >= 15);
  });
});
