import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { AppError } from "../utils/errors.js";

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  if (err instanceof mongoose.Error.CastError) {
    res.status(400).json({ error: `Invalid identifier for ${err.path}` });
    return;
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const firstMsg = Object.values(err.errors)[0]?.message || "Validation failed";
    res.status(400).json({ error: firstMsg });
    return;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: number }).code === 11000
  ) {
    res.status(409).json({ error: "A record with that unique value already exists" });
    return;
  }
  console.error("[error]", err instanceof Error ? err.message : "Unknown error");
  res.status(500).json({ error: "Internal server error" });
}
