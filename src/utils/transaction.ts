import mongoose, { ClientSession } from "mongoose";

let supportsTransactions: boolean | null = null;

/**
 * Runs work inside a MongoDB transaction when the connected server supports
 * replica-set transactions, and falls back gracefully on standalone local
 * mongod instances (where atomic conditional updates still enforce safety).
 */
export async function withOptionalTransaction<T>(
  work: (session: ClientSession | null) => Promise<T>
): Promise<T> {
  if (supportsTransactions === false) {
    return work(null);
  }

  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    supportsTransactions = true;
    return result;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes("Transaction numbers are only allowed on a replica set") ||
      msg.includes("Sessions are not supported")
    ) {
      supportsTransactions = false;
      return work(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
}
