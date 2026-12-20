import { describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { createRateLimiter, securityHeaders } from "../rateLimit";
import { errorHandler } from "../errorHandler";
import { requireAuth, signAuthToken } from "../auth";
import { AppError } from "../../utils/errors";

function mockRes() {
  const headers: Record<string, string> = {};
  const res: any = {
    statusCode: 200,
    body: null,
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    getHeader(k: string) {
      return headers[k];
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe("Security & Error Middleware", () => {
  it("sets security headers", () => {
    const res = mockRes();
    const next = vi.fn();
    securityHeaders({} as any, res, next);
    expect(res.getHeader("X-Content-Type-Options")).toBe("nosniff");
    expect(res.getHeader("X-Frame-Options")).toBe("DENY");
    expect(next).toHaveBeenCalledOnce();
  });

  it("enforces rate limits with 429 and Retry-After", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
    const req: any = { headers: {}, ip: "10.0.0.1", baseUrl: "/api/auth" };

    const next1 = vi.fn();
    limiter(req, mockRes(), next1);
    expect(next1).toHaveBeenCalledOnce();

    const next2 = vi.fn();
    limiter(req, mockRes(), next2);
    expect(next2).toHaveBeenCalledOnce();

    const res3 = mockRes();
    const next3 = vi.fn();
    limiter(req, res3, next3);
    expect(next3).not.toHaveBeenCalled();
    expect(res3.statusCode).toBe(429);
    expect(res3.getHeader("Retry-After")).toBeDefined();
  });

  it("rejects missing/invalid JWT in requireAuth and accepts valid token", () => {
    const nextMissing = vi.fn();
    requireAuth({ headers: {} } as any, mockRes(), nextMissing);
    expect(nextMissing.mock.calls[0][0]).toBeInstanceOf(AppError);
    expect(nextMissing.mock.calls[0][0].statusCode).toBe(401);

    const token = signAuthToken({ userId: "u1", role: "player" });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    const nextValid = vi.fn();
    requireAuth(req, mockRes(), nextValid);
    expect(nextValid).toHaveBeenCalledWith();
    expect(req.auth?.userId).toBe("u1");
    expect(req.auth?.role).toBe("player");
  });

  it("handles CastError, duplicate key 11000, and unknown errors safely", () => {
    const castRes = mockRes();
    errorHandler(
      new mongoose.Error.CastError("ObjectId", "bad-id", "_id"),
      {} as any,
      castRes,
      vi.fn()
    );
    expect(castRes.statusCode).toBe(400);

    const dupRes = mockRes();
    errorHandler({ code: 11000 }, {} as any, dupRes, vi.fn());
    expect(dupRes.statusCode).toBe(409);

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const unknownRes = mockRes();
    errorHandler(new Error("sensitive db string"), {} as any, unknownRes, vi.fn());
    expect(unknownRes.statusCode).toBe(500);
    expect(unknownRes.body).toEqual({ error: "Internal server error" });
    errSpy.mockRestore();
  });
});
