import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { UserModel } from "../modules/users/user.model.js";
import { AppError } from "../utils/errors.js";

export interface AuthPayload {
  userId: string;
  role: "player" | "admin";
}

export interface AuthedRequest extends Request {
  auth?: AuthPayload;
}

export function signAuthToken(payload: AuthPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: "7d" });
}

export function requireAuth(
  req: AuthedRequest,
  _res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return next(new AppError("Authentication required", 401));
  }
  const token = header.slice(7);
  try {
    const decoded = jwt.verify(token, env.jwtSecret) as AuthPayload;
    req.auth = decoded;
    next();
  } catch {
    next(new AppError("Invalid or expired token", 401));
  }
}

export async function requireAdmin(
  req: AuthedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.auth) {
    return next(new AppError("Authentication required", 401));
  }
  if (req.auth.role !== "admin") {
    return next(new AppError("Admin privileges required", 403));
  }
  try {
    const dbUser = await UserModel.findById(req.auth.userId).select("role").lean();
    if (!dbUser || dbUser.role !== "admin") {
      return next(new AppError("Admin privileges required", 403));
    }
    next();
  } catch (err) {
    next(err);
  }
}
