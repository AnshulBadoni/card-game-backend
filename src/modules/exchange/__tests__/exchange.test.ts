import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import { assertInstanceEligible, makeTxId } from "../exchange.service.js";

describe("Card Exchange Service", () => {
  const baseCfg: any = {
    disabledCardIds: [],
    disabledEditions: [],
    tradingCooldownMinutes: 10,
  };

  const makeInst = (overrides: Record<string, unknown> = {}): any => ({
    instanceId: "CARD-10001",
    cardId: new mongoose.Types.ObjectId(),
    edition: "Standard",
    tradable: true,
    tradableInMarketplace: true,
    tradableInAuction: true,
    giftable: true,
    status: "owned",
    frozenReason: "",
    lastTradedAt: null,
    ...overrides,
  });

  it("rejects frozen, listed, in-auction, and non-tradable card instances", () => {
    expect(() =>
      assertInstanceEligible(makeInst({ status: "frozen", frozenReason: "Moderation hold" }), baseCfg, "marketplace")
    ).toThrow("Moderation hold");

    expect(() =>
      assertInstanceEligible(makeInst({ status: "listed" }), baseCfg, "gift")
    ).toThrow("currently listed");

    expect(() =>
      assertInstanceEligible(makeInst({ status: "in_auction" }), baseCfg, "marketplace")
    ).toThrow("currently in_auction");

    expect(() =>
      assertInstanceEligible(makeInst({ tradable: false }), baseCfg, "marketplace")
    ).toThrow("non-tradable");
  });

  it("enforces admin disabled cards/editions, channel restrictions, and trading cooldowns", () => {
    const cardId = new mongoose.Types.ObjectId();
    expect(() =>
      assertInstanceEligible(
        makeInst({ cardId }),
        { ...baseCfg, disabledCardIds: [cardId.toString()] },
        "marketplace"
      )
    ).toThrow("disabled for this card");

    expect(() =>
      assertInstanceEligible(
        makeInst({ edition: "First Edition" }),
        { ...baseCfg, disabledEditions: ["First Edition"] },
        "auction"
      )
    ).toThrow("disabled for First Edition");

    expect(() =>
      assertInstanceEligible(makeInst({ giftable: false }), baseCfg, "gift")
    ).toThrow("cannot be gifted");

    expect(() =>
      assertInstanceEligible(
        makeInst({ lastTradedAt: new Date(Date.now() - 60_000) }),
        baseCfg,
        "marketplace"
      )
    ).toThrow("trading cooldown");
  });

  it("generates unique transaction IDs", () => {
    const a = makeTxId("CTX");
    const b = makeTxId("CTX");
    expect(a).not.toBe(b);
    expect(a.startsWith("CTX-")).toBe(true);
  });
});
