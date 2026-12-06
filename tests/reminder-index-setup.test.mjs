import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { sourceLoader } from "./helpers/reminder-source-loader.mjs";
const uri = process.env.REMINDER_TEST_MONGO_URI;
test(
  "index setup targets the explicitly configured database and preserves legacy receipts",
  { skip: !uri },
  async () => {
    const client = await new MongoClient(uri).connect();
    const name = `reminder_index_test_${randomUUID().replaceAll("-", "")}`,
      db = client.db(name);
    try {
      const legacy = {
        id: "legacy-job",
        idempotencyKey: "legacy-receipt-key",
        userId: "Alice",
        programSlug: "alpha:beta",
        milestoneId: "gamma",
        offset: "2d",
        deadline: "2026-03-31T18:00:00Z",
        status: "SENT",
      };
      await db.collection("reminder_outbox").insertOne(legacy);
      await db
        .collection("reminder_delivery_audit")
        .insertOne({ _id: "receipt:legacy-receipt-key", status: "SENT" });
      await promisify(execFile)(
        process.execPath,
        ["scripts/setup-reminder-indexes.mjs"],
        {
          env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: ` ${name} ` },
          timeout: 20000,
        },
      );
      const { buildIdempotencyKey } = sourceLoader()(
        "src/lib/reminders/scheduler.ts",
      );
      const expected = buildIdempotencyKey(
        legacy.userId,
        legacy.programSlug,
        legacy.milestoneId,
        legacy.offset,
        legacy.deadline,
      );
      const migrated = await db
        .collection("reminder_outbox")
        .findOne({ id: legacy.id });
      assert.equal(migrated.logicalKeyV2, expected);
      assert.equal(migrated.idempotencyKey, legacy.idempotencyKey);
      assert.equal(
        await db
          .collection("reminder_delivery_audit")
          .countDocuments({ _id: "receipt:legacy-receipt-key" }),
        1,
      );
      await assert.rejects(
        db
          .collection("reminder_outbox")
          .insertOne({
            ...legacy,
            id: "duplicate",
            idempotencyKey: "different",
            logicalKeyV2: expected,
          }),
        (error) => error.code === 11000,
      );
      const indexes = await db.collection("reminder_outbox").indexes();
      assert.ok(
        indexes.some((index) => index.key.logicalKeyV2 === 1 && index.unique),
      );
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
);
