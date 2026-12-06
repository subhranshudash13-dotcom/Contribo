// Run before enabling reminder workers. Fail on duplicate legacy data; never weaken uniqueness.
// Export the same MONGODB_URI and MONGODB_DB used by the deployed workers.
// Do not auto-load a different .env file from the application.
import { MongoClient } from "mongodb";
if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
const client = await new MongoClient(process.env.MONGODB_URI).connect();
try {
  let dbName = process.env.MONGODB_DB?.trim();
  if (!dbName) {
    try {
      dbName = new URL(
        process.env.MONGODB_URI.replace("mongodb+srv://", "https://").replace(
          "mongodb://",
          "https://",
        ),
      ).pathname
        .replace(/^\//, "")
        .split("?")[0];
    } catch {
      /* Same fallback as the app resolver. */
    }
  }
  const db = client.db(dbName || "contribo");
  for await (const job of db.collection("reminder_outbox").find({})) {
    const logicalKeyV2 = `reminder:v2:${JSON.stringify([job.userId, job.programSlug, job.milestoneId, job.offset, Date.parse(job.deadline)])}`;
    await db
      .collection("reminder_outbox")
      .updateOne({ _id: job._id }, { $set: { logicalKeyV2 } });
  }
  await db
    .collection("reminder_outbox")
    .createIndex(
      { logicalKeyV2: 1 },
      {
        unique: true,
        partialFilterExpression: { logicalKeyV2: { $type: "string" } },
      },
    );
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
