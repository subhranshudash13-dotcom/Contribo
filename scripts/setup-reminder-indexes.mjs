// Run before enabling reminder workers. Fail on duplicate legacy data; never weaken uniqueness.
import "dotenv/config";
import { MongoClient } from "mongodb";
if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
const client = await new MongoClient(process.env.MONGODB_URI).connect();
try {
  const db = client.db(process.env.MONGODB_DB || undefined);
  await db
    .collection("reminder_subscriptions")
    .createIndex({ id: 1 }, { unique: true });
  await db
    .collection("reminder_outbox")
    .createIndex({ id: 1 }, { unique: true });
  await db
    .collection("reminder_outbox")
    .createIndex({ idempotencyKey: 1 }, { unique: true });
  await db
    .collection("reminder_outbox")
    .createIndex({ status: 1, scheduledFor: 1 });
  await db
    .collection("reminder_delivery_audit")
    .createIndex({ userId: 1, timestamp: -1 });
  console.log("Reminder indexes ready");
} finally {
  await client.close();
}
