import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { sourceLoader } from "./helpers/reminder-source-loader.mjs";

const uri = process.env.REMINDER_TEST_MONGO_URI;
test(
  "durable reminder transactions and worker races",
  { skip: !uri },
  async (t) => {
    const client = await new MongoClient(uri, {
      serverSelectionTimeoutMS: 5000,
    }).connect();
    const db = client.db(`reminder_test_${randomUUID().replaceAll("-", "")}`);
    const repo = sourceLoader({ "../db": { getDb: async () => db } })(
      "src/lib/repositories/reminders.ts",
    );
    const early = new Date("2026-03-01T00:00:00Z"),
      due = new Date("2026-03-29T19:00:00Z");
    async function seed() {
      await db.collection("reminder_subscriptions").deleteMany({});
      await db.collection("reminder_outbox").deleteMany({});
      await db.collection("reminder_delivery_audit").deleteMany({});
      return repo.createReminderSubscription({
        userId: "alice",
        programSlug: "gsoc",
        milestoneId: "submit",
        milestoneLabel: "Submit",
        deadline: "2026-03-31T18:00:00Z",
        offsets: ["2d"],
        now: early,
      });
    }
    try {
      await db
        .collection("reminder_outbox")
        .createIndex({ idempotencyKey: 1 }, { unique: true });
      await db
        .collection("reminder_outbox")
        .createIndex({ id: 1 }, { unique: true });
      await t.test(
        "final claim crash is terminal and owner can recover without duplicate receipt",
        async () => {
          await seed();
          await db.collection("reminder_outbox").updateOne(
            {},
            {
              $set: {
                status: "LEASED",
                attempts: 3,
                leaseId: "dead",
                leasedUntil: due.toISOString(),
              },
            },
          );
          assert.equal(
            (await repo.processOutboxQueue({ workerId: "sweep", now: due }))
              .processed,
            0,
          );
          const failed = await db.collection("reminder_outbox").findOne({});
          assert.equal(failed.status, "FAILED");
          assert.match(failed.lastError, /owner recovery/);
          assert.equal(
            (await repo.getUserDeliveryAudit("alice"))[0].status,
            "FAILED",
          );
          assert.equal(
            await repo.recoverFailedReminder("eve", failed.id, due),
            false,
          );
          assert.equal(
            await repo.recoverFailedReminder("alice", failed.id, due),
            true,
          );
          assert.equal(
            (await repo.processOutboxQueue({ workerId: "recovered", now: due }))
              .successes,
            1,
          );
          assert.equal(
            (await repo.processOutboxQueue({ workerId: "duplicate", now: due }))
              .processed,
            0,
          );
          assert.equal(
            (await repo.getUserDeliveryAudit("alice")).filter(
              (a) => a.status === "SENT",
            ).length,
            1,
          );
        },
      );
      await t.test(
        "Mongo resubscription and deadline restoration preserve one manageable job",
        async () => {
          const first = await seed();
          await repo.cancelReminderSubscription(
            "alice",
            first.subscription.id,
            early,
          );
          const second = await repo.createReminderSubscription({
            userId: "alice",
            programSlug: "gsoc",
            milestoneId: "submit",
            milestoneLabel: "Submit",
            deadline: "2026-03-31T18:00:00Z",
            offsets: ["2d"],
            now: early,
          });
          assert.equal(second.scheduledJobsCount, 1);
          assert.equal(
            (await db.collection("reminder_outbox").findOne({})).subscriptionId,
            second.subscription.id,
          );
          for (const newDeadline of [
            "2026-04-15T18:00:00Z",
            "2026-03-31T18:00:00Z",
          ])
            await repo.updateMilestoneDeadline({
              userId: "alice",
              programSlug: "gsoc",
              milestoneId: "submit",
              newDeadline,
              now: early,
            });
          assert.equal(
            (await repo.processOutboxQueue({ workerId: "restored", now: due }))
              .successes,
            1,
          );
          assert.equal(
            (await repo.getUserDeliveryAudit("alice")).filter(
              (a) => a.status === "SENT",
            ).length,
            1,
          );
        },
      );
      for (const action of ["takeover", "cancel", "deadline"])
        await t.test(`${action} fences a slow Mongo worker`, async () => {
          const { subscription } = await seed();
          let release, enter;
          const gate = new Promise((resolve) => (release = resolve)),
            entered = new Promise((resolve) => (enter = resolve));
          const slow = repo.processOutboxQueue({
            workerId: "same",
            now: due,
            leaseDurationMs: 30000,
            deliverFn: async () => {
              enter();
              await gate;
              return true;
            },
          });
          try {
            await Promise.race([
              entered,
              slow.then(() => {
                throw Error("Worker settled before entering sink");
              }),
            ]);
            assert.equal(
              (
                await repo.processOutboxQueue({
                  workerId: "parallel",
                  now: due,
                })
              ).processed,
              0,
            );
            if (action === "takeover")
              assert.equal(
                (
                  await repo.processOutboxQueue({
                    workerId: "same",
                    now: new Date(due.getTime() + 31000),
                  })
                ).successes,
                1,
              );
            if (action === "cancel")
              await repo.cancelReminderSubscription(
                "alice",
                subscription.id,
                due,
              );
            if (action === "deadline")
              await repo.updateMilestoneDeadline({
                userId: "alice",
                programSlug: "gsoc",
                milestoneId: "submit",
                newDeadline: "2026-04-15T18:00:00Z",
                now: due,
              });
          } finally {
            release();
          }
          assert.equal((await slow).successes, 0);
          const old = await db.collection("reminder_outbox").findOne({
            subscriptionId: subscription.id,
            deadline: "2026-03-31T18:00:00Z",
          });
          assert.equal(
            old.status,
            action === "takeover"
              ? "SENT"
              : action === "cancel"
                ? "CANCELLED"
                : "SUPERSEDED",
          );
          assert.equal(
            (await repo.getUserDeliveryAudit("alice")).filter(
              (a) => a.status === "SENT",
            ).length,
            action === "takeover" ? 1 : 0,
          );
        });
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
);
