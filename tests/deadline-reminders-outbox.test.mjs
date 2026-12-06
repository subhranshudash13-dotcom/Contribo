import test from "node:test";
import assert from "node:assert/strict";
import { sourceLoader } from "./helpers/reminder-source-loader.mjs";

const dbMock = {
  getDb: async () => null, // trigger memory fallback cleanly
};

const loader = sourceLoader({
  "@/lib/db": dbMock,
  "../db": dbMock,
});

const {
  calculateScheduledTime,
  isValidIsoDate,
  buildIdempotencyKey,
  generateOutboxJobsForSubscription,
  reconcileSubscriptionJobs,
  leaseDueJobs,
  executeOutboxJob,
} = loader("src/lib/reminders/scheduler.ts");

const {
  createReminderSubscription,
  getUserSubscriptions,
  cancelReminderSubscription,
  updateMilestoneDeadline,
  getUserDeliveryAudit,
  processOutboxQueue,
  resetRemindersMemoryStore,
  getInMemoryOutboxJobs,
  recoverFailedReminder,
} = loader("src/lib/repositories/reminders.ts");

test.beforeEach(() => {
  resetRemindersMemoryStore();
});

test("1. Schedule calculation & RFC-compliant ISO verification", async (t) => {
  await t.test(
    "calculates correct trigger time for 7d, 2d, 24h, 2h offsets",
    () => {
      const deadline = "2026-05-01T18:00:00.000Z";
      const deadlineMs = Date.parse(deadline);

      const sched7d = calculateScheduledTime(deadline, "7d");
      assert.ok(sched7d);
      assert.equal(sched7d.getTime(), deadlineMs - 7 * 24 * 60 * 60 * 1000);

      const sched2d = calculateScheduledTime(deadline, "2d");
      assert.ok(sched2d);
      assert.equal(sched2d.getTime(), deadlineMs - 2 * 24 * 60 * 60 * 1000);

      const sched24h = calculateScheduledTime(deadline, "24h");
      assert.ok(sched24h);
      assert.equal(sched24h.getTime(), deadlineMs - 24 * 60 * 60 * 1000);

      const sched2h = calculateScheduledTime(deadline, "2h");
      assert.ok(sched2h);
      assert.equal(sched2h.getTime(), deadlineMs - 2 * 60 * 60 * 1000);
    },
  );

  await t.test(
    "rejects malformed, non-ISO or missing deadlines as unschedulable",
    () => {
      assert.equal(isValidIsoDate(""), false);
      assert.equal(isValidIsoDate(null), false);
      assert.equal(isValidIsoDate("not-a-date"), false);
      assert.equal(isValidIsoDate(undefined), false);

      assert.equal(calculateScheduledTime("invalid-date", "7d"), null);
      assert.equal(calculateScheduledTime("", "2d"), null);
    },
  );
});

test("2. Idempotency key construction & duplicate avoidance", async (t) => {
  await t.test(
    "generates deterministic idempotency keys for unique job identification",
    () => {
      const key1 = buildIdempotencyKey(
        "user123",
        "gsoc",
        "gsoc:submit:0",
        "2d",
        "2026-03-31T18:00:00.000Z",
      );
      const key2 = buildIdempotencyKey(
        "user123",
        "gsoc",
        "gsoc:submit:0",
        "2d",
        "2026-03-31T18:00:00.000Z",
      );
      const keyDifferentOffset = buildIdempotencyKey(
        "user123",
        "gsoc",
        "gsoc:submit:0",
        "7d",
        "2026-03-31T18:00:00.000Z",
      );

      assert.equal(key1, key2);
      assert.notEqual(key1, keyDifferentOffset);
      assert.ok(key1.includes("user123"));
      assert.ok(key1.includes("gsoc"));
      assert.ok(key1.includes("2d"));
    },
  );
});

test("3. Future vs past offset filtering on generation", async (t) => {
  await t.test(
    "only enqueues trigger offsets that are in the future relative to fake clock",
    () => {
      const fakeNow = new Date("2026-03-25T12:00:00.000Z");
      const deadline = "2026-03-31T18:00:00.000Z"; // ~6.25 days away

      const subscription = {
        id: "sub_test_1",
        userId: "usr_alpha",
        programSlug: "gsoc",
        milestoneId: "gsoc:proposal-final:0",
        milestoneLabel: "Final Proposal Submission",
        deadline,
        offsets: ["7d", "2d", "24h", "2h"],
        notificationChannel: "in_app",
        status: "active",
        createdAt: fakeNow.toISOString(),
        updatedAt: fakeNow.toISOString(),
      };

      // 7d before deadline is 2026-03-24T18:00:00.000Z, which is in the PAST relative to fakeNow (March 25)!
      // 2d, 24h, 2h are in the FUTURE.
      const jobs = generateOutboxJobsForSubscription(subscription, fakeNow);

      assert.equal(jobs.length, 3);
      const scheduledOffsets = jobs.map((j) => j.offset);
      assert.ok(
        !scheduledOffsets.includes("7d"),
        "Past 7d offset should not be scheduled",
      );
      assert.ok(scheduledOffsets.includes("2d"));
      assert.ok(scheduledOffsets.includes("24h"));
      assert.ok(scheduledOffsets.includes("2h"));
    },
  );
});

test("4. Atomic lease concurrency & worker isolation", async (t) => {
  await t.test(
    "leases due jobs to worker 1 and prevents worker 2 from claiming concurrent lease",
    () => {
      const fakeNow = new Date("2026-03-30T10:00:00.000Z");
      const job = {
        id: "job_due_1",
        idempotencyKey: "key_due_1",
        subscriptionId: "sub_1",
        userId: "usr_1",
        programSlug: "gsoc",
        milestoneId: "m1",
        milestoneLabel: "Proposal",
        offset: "24h",
        deadline: "2026-03-31T00:00:00.000Z",
        scheduledFor: "2026-03-30T00:00:00.000Z", // due 10 hours ago
        status: "SCHEDULED",
        attempts: 0,
        maxAttempts: 3,
        leasedUntil: null,
        leaseId: null,
        lastError: null,
        sentAt: null,
        createdAt: fakeNow.toISOString(),
        updatedAt: fakeNow.toISOString(),
      };

      // Worker 1 claims lease
      const { leased: w1Leased, remaining } = leaseDueJobs(
        [job],
        "worker_1",
        30_000,
        fakeNow,
      );
      assert.equal(w1Leased.length, 1);
      assert.equal(w1Leased[0].status, "LEASED");
      assert.ok(w1Leased[0].leaseId.startsWith("worker_1:"));
      assert.equal(w1Leased[0].attempts, 1);

      // Worker 2 attempts to claim while lease is active
      const { leased: w2Leased } = leaseDueJobs(
        remaining,
        "worker_2",
        30_000,
        fakeNow,
      );
      assert.equal(
        w2Leased.length,
        0,
        "Worker 2 must not claim job with active lease",
      );

      // Fast-forward time past lease expiry (e.g. 45 seconds later)
      const laterNow = new Date(fakeNow.getTime() + 45_000);
      const { leased: w2ExpiredClaim } = leaseDueJobs(
        remaining,
        "worker_2",
        30_000,
        laterNow,
      );
      assert.equal(
        w2ExpiredClaim.length,
        1,
        "Worker 2 should claim job once previous lease expired",
      );
      assert.ok(w2ExpiredClaim[0].leaseId.startsWith("worker_2:"));
      assert.equal(w2ExpiredClaim[0].attempts, 2);
    },
  );
});

test("5. Execution lifecycle, retries, and audit logging", async (t) => {
  await t.test(
    "successful delivery transitions job to SENT and records audit",
    async () => {
      const fakeNow = new Date("2026-03-30T10:00:00.000Z");
      const job = {
        id: "job_exec_1",
        idempotencyKey: "key_exec_1",
        subscriptionId: "sub_1",
        userId: "usr_owner",
        programSlug: "gsoc",
        milestoneId: "m1",
        milestoneLabel: "Proposal",
        offset: "24h",
        deadline: "2026-03-31T00:00:00.000Z",
        scheduledFor: "2026-03-30T00:00:00.000Z",
        status: "LEASED",
        attempts: 1,
        maxAttempts: 3,
        leasedUntil: null,
        leaseId: "worker_1",
        lastError: null,
        sentAt: null,
        createdAt: fakeNow.toISOString(),
        updatedAt: fakeNow.toISOString(),
      };

      const { job: completedJob, auditRecord } = await executeOutboxJob(
        job,
        async () => true,
        fakeNow,
      );

      assert.equal(completedJob.status, "SENT");
      assert.equal(completedJob.sentAt, fakeNow.toISOString());
      assert.equal(completedJob.leaseId, null);
      assert.equal(auditRecord.status, "SENT");
      assert.equal(auditRecord.userId, "usr_owner");
    },
  );

  await t.test(
    "failed delivery retries until maxAttempts then marks FAILED",
    async () => {
      const fakeNow = new Date("2026-03-30T10:00:00.000Z");
      const job = {
        id: "job_fail_1",
        idempotencyKey: "key_fail_1",
        subscriptionId: "sub_1",
        userId: "usr_owner",
        programSlug: "gsoc",
        milestoneId: "m1",
        milestoneLabel: "Proposal",
        offset: "24h",
        deadline: "2026-03-31T00:00:00.000Z",
        scheduledFor: "2026-03-30T00:00:00.000Z",
        status: "LEASED",
        attempts: 2,
        maxAttempts: 3,
        leasedUntil: null,
        leaseId: "worker_1",
        lastError: null,
        sentAt: null,
        createdAt: fakeNow.toISOString(),
        updatedAt: fakeNow.toISOString(),
      };

      // Attempt 2 failure -> should backoff to SCHEDULED
      const { job: retriedJob } = await executeOutboxJob(
        job,
        async () => {
          throw new Error("SMTP Timeout");
        },
        fakeNow,
      );
      assert.equal(retriedJob.status, "SCHEDULED");
      assert.equal(retriedJob.lastError, "Delivery handler threw an error");

      // Attempt 3 failure -> should be permanently FAILED
      retriedJob.attempts = 3;
      retriedJob.status = "LEASED";
      const { job: deadLetterJob, auditRecord } = await executeOutboxJob(
        retriedJob,
        async () => false,
        fakeNow,
      );
      assert.equal(deadLetterJob.status, "FAILED");
      assert.equal(auditRecord.status, "FAILED");
    },
  );
});

test("6. Deadline change supersession & opt-out reconciliation", async (t) => {
  await t.test(
    "supersedes outdated jobs when milestone deadline extends",
    () => {
      const fakeNow = new Date("2026-03-20T10:00:00.000Z");
      const oldDeadline = "2026-03-31T18:00:00.000Z";
      const newDeadline = "2026-04-15T18:00:00.000Z";

      const sub = {
        id: "sub_reconcile",
        userId: "usr_bob",
        programSlug: "lfx",
        milestoneId: "lfx:apply:0",
        milestoneLabel: "LFX Mentorship Application",
        deadline: oldDeadline,
        offsets: ["7d", "2d"],
        notificationChannel: "in_app",
        status: "active",
        createdAt: fakeNow.toISOString(),
        updatedAt: fakeNow.toISOString(),
      };

      const oldJobs = generateOutboxJobsForSubscription(sub, fakeNow);
      assert.equal(oldJobs.length, 2);

      // Update deadline on subscription
      sub.deadline = newDeadline;
      const { activeJobs, supersededJobIds, newJobs } =
        reconcileSubscriptionJobs(oldJobs, sub, fakeNow);

      assert.equal(supersededJobIds.length, 2);
      assert.equal(newJobs.length, 2);
      assert.equal(activeJobs.length, 2);
      assert.equal(activeJobs[0].deadline, newDeadline);
    },
  );

  await t.test("cancels pending jobs when user unsubscribes / cancels", () => {
    const fakeNow = new Date("2026-03-20T10:00:00.000Z");
    const sub = {
      id: "sub_cancelled",
      userId: "usr_bob",
      programSlug: "lfx",
      milestoneId: "lfx:apply:0",
      milestoneLabel: "LFX Mentorship Application",
      deadline: "2026-04-10T18:00:00.000Z",
      offsets: ["7d", "2d"],
      notificationChannel: "in_app",
      status: "cancelled",
      createdAt: fakeNow.toISOString(),
      updatedAt: fakeNow.toISOString(),
    };

    const jobs = [
      { id: "j1", status: "SCHEDULED", deadline: sub.deadline },
      { id: "j2", status: "LEASED", deadline: sub.deadline },
      { id: "j3", status: "SENT", deadline: sub.deadline },
    ];

    const { supersededJobIds, activeJobs } = reconcileSubscriptionJobs(
      jobs,
      sub,
      fakeNow,
    );
    assert.deepEqual(supersededJobIds.sort(), ["j1", "j2"]);
    assert.equal(activeJobs.length, 1);
    assert.equal(activeJobs[0].id, "j3"); // SENT job remains
  });
});

test("7. End-to-end repository operations & ownership guardrails", async (t) => {
  await t.test(
    "creates subscription, retrieves for owner only, and cancels correctly",
    async () => {
      const fakeNow = new Date("2026-03-01T12:00:00.000Z");

      const { subscription, scheduledJobsCount } =
        await createReminderSubscription({
          userId: "alice_123",
          programSlug: "gsoc",
          milestoneId: "gsoc:submit:0",
          milestoneLabel: "Submit proposal",
          deadline: "2026-03-31T18:00:00.000Z",
          offsets: ["7d", "2d", "24h"],
          now: fakeNow,
        });

      assert.equal(subscription.userId, "alice_123");
      assert.equal(scheduledJobsCount, 3);

      // Owner checks
      const aliceSubs = await getUserSubscriptions("alice_123");
      assert.equal(aliceSubs.length, 1);

      const eveSubs = await getUserSubscriptions("eve_attacker");
      assert.equal(eveSubs.length, 0);

      // Eve cannot cancel Alice's subscription
      const unauthCancel = await cancelReminderSubscription(
        "eve_attacker",
        subscription.id,
        fakeNow,
      );
      assert.equal(unauthCancel.success, false);

      // Alice cancels her subscription
      const authCancel = await cancelReminderSubscription(
        "alice_123",
        subscription.id,
        fakeNow,
      );
      assert.equal(authCancel.success, true);

      const updatedSubs = await getUserSubscriptions("alice_123");
      assert.equal(updatedSubs[0].status, "cancelled");

      // Verify outbox jobs were cancelled
      const jobs = getInMemoryOutboxJobs();
      assert.ok(jobs.every((j) => j.status === "CANCELLED"));
    },
  );

  await t.test(
    "reconciles jobs on deadline update via repository",
    async () => {
      const fakeNow = new Date("2026-03-01T12:00:00.000Z");
      await createReminderSubscription({
        userId: "carol_789",
        programSlug: "gsoc",
        milestoneId: "gsoc:submit:0",
        milestoneLabel: "Submit proposal",
        deadline: "2026-03-25T18:00:00.000Z",
        offsets: ["7d", "2d"],
        now: fakeNow,
      });

      const updateRes = await updateMilestoneDeadline({
        userId: "carol_789",
        programSlug: "gsoc",
        milestoneId: "gsoc:submit:0",
        newDeadline: "2026-04-10T18:00:00.000Z",
        now: fakeNow,
      });
      assert.equal(updateRes.reconciledCount, 2);
    },
  );

  await t.test("processes due jobs through processOutboxQueue", async () => {
    const fakeNow = new Date("2026-03-29T19:00:00.000Z");

    await createReminderSubscription({
      userId: "bob_456",
      programSlug: "gsoc",
      milestoneId: "gsoc:submit:0",
      milestoneLabel: "Submit proposal",
      deadline: "2026-03-31T18:00:00.000Z",
      offsets: ["2d", "24h"],
      now: new Date("2026-03-01T00:00:00.000Z"),
    });

    // At fakeNow (March 29 19:00), the 2d offset (March 29 18:00) is due!
    const queueResult = await processOutboxQueue({
      workerId: "test_worker",
      now: fakeNow,
    });

    assert.equal(queueResult.processed, 1);
    assert.equal(queueResult.successes, 1);
    assert.equal(queueResult.failures, 0);

    const auditHistory = await getUserDeliveryAudit("bob_456");
    assert.equal(auditHistory.length, 1);
    assert.equal(auditHistory[0].status, "SENT");
    assert.equal(auditHistory[0].offset, "2d");
  });
});

const createdAt = new Date("2026-03-01T00:00:00Z");
const dueAt = new Date("2026-03-29T19:00:00Z");
async function seedDue() {
  return createReminderSubscription({
    userId: "alice",
    programSlug: "gsoc",
    milestoneId: "submit",
    milestoneLabel: "Submit",
    deadline: "2026-03-31T18:00:00Z",
    offsets: ["2d"],
    now: createdAt,
  });
}

test("final-attempt lease death becomes terminal; explicit recovery is owner scoped", async () => {
  const { subscription } = await seedDue();
  const original = getInMemoryOutboxJobs()[0];
  const dead = {
    ...original,
    status: "LEASED",
    attempts: 3,
    leasedUntil: dueAt.toISOString(),
    leaseId: "dead-worker",
  };
  const result = leaseDueJobs([dead], "recovery", 30000, dueAt);
  assert.equal(result.leased.length, 0);
  assert.equal(result.remaining[0].status, "FAILED");
  assert.match(result.remaining[0].lastError, /owner recovery/);
  // Exercise the persisted failure/recovery path with a deterministic local sink.
  for (let i = 0; i < 3; i++)
    await processOutboxQueue({
      workerId: "w",
      now: new Date(dueAt.getTime() + i * 10000),
      deliverFn: async () => false,
    });
  const failed = getInMemoryOutboxJobs()[0];
  assert.equal(failed.status, "FAILED");
  assert.equal(await recoverFailedReminder("eve", failed.id, dueAt), false);
  assert.equal(await recoverFailedReminder("alice", failed.id, dueAt), true);
  const sent = await processOutboxQueue({ workerId: "recovered", now: dueAt });
  assert.equal(sent.successes, 1);
  assert.equal(await recoverFailedReminder("alice", failed.id, dueAt), false);
  assert.equal(
    (await getUserDeliveryAudit("alice")).filter((a) => a.status === "SENT")
      .length,
    1,
  );
  assert.equal(subscription.userId, "alice");
});

test("claims are published before awaiting the sink; stale takeover cannot finish twice", async () => {
  await seedDue();
  let release, entered;
  const inside = new Promise((resolve) => (entered = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const first = processOutboxQueue({
    workerId: "same-worker",
    now: dueAt,
    leaseDurationMs: 1000,
    deliverFn: async () => {
      entered();
      await gate;
      return true;
    },
  });
  await inside;
  assert.equal(
    (await processOutboxQueue({ workerId: "parallel", now: dueAt })).processed,
    0,
  );
  const second = await processOutboxQueue({
    workerId: "same-worker",
    now: new Date(dueAt.getTime() + 2000),
  });
  assert.equal(second.successes, 1);
  release();
  assert.equal((await first).successes, 0);
  assert.equal(getInMemoryOutboxJobs()[0].status, "SENT");
  assert.equal(
    (await getUserDeliveryAudit("alice")).filter((a) => a.status === "SENT")
      .length,
    1,
  );
});

for (const action of ["cancel", "deadline"])
  test(`${action} during delivery fences completion`, async () => {
    const { subscription } = await seedDue();
    let release, entered;
    const inside = new Promise((resolve) => (entered = resolve)),
      gate = new Promise((resolve) => (release = resolve));
    const worker = processOutboxQueue({
      workerId: "slow",
      now: dueAt,
      deliverFn: async () => {
        entered();
        await gate;
        return true;
      },
    });
    await inside;
    if (action === "cancel")
      await cancelReminderSubscription("alice", subscription.id, dueAt);
    else
      await updateMilestoneDeadline({
        userId: "alice",
        programSlug: "gsoc",
        milestoneId: "submit",
        newDeadline: "2026-04-15T18:00:00Z",
        now: dueAt,
      });
    release();
    assert.equal((await worker).successes, 0);
    assert.equal(
      getInMemoryOutboxJobs()[0].status,
      action === "cancel" ? "CANCELLED" : "SUPERSEDED",
    );
    assert.equal(
      (await getUserDeliveryAudit("alice")).filter((a) => a.status === "SENT")
        .length,
      0,
    );
  });

test("logical tuple keys preserve exact accounts and cannot collide on separators", () => {
  assert.notEqual(
    buildIdempotencyKey("alice", "alpha:beta", "gamma", "2d", "2026-03-31"),
    buildIdempotencyKey("alice", "alpha", "beta:gamma", "2d", "2026-03-31"),
  );
  assert.notEqual(
    buildIdempotencyKey("Alice", "alpha", "gamma", "2d", "2026-03-31"),
    buildIdempotencyKey("alice", "alpha", "gamma", "2d", "2026-03-31"),
  );
});
test("resubscription and A-B-A deadline edits restore a manageable unsent reminder", async () => {
  const first = await seedDue();
  await cancelReminderSubscription("alice", first.subscription.id, createdAt);
  const second = await seedDue();
  assert.equal(second.scheduledJobsCount, 1);
  assert.equal(
    getInMemoryOutboxJobs()[0].subscriptionId,
    second.subscription.id,
  );
  await updateMilestoneDeadline({
    userId: "alice",
    programSlug: "gsoc",
    milestoneId: "submit",
    newDeadline: "2026-04-15T18:00:00Z",
    now: createdAt,
  });
  await updateMilestoneDeadline({
    userId: "alice",
    programSlug: "gsoc",
    milestoneId: "submit",
    newDeadline: "2026-03-31T18:00:00Z",
    now: createdAt,
  });
  assert.equal(
    (await processOutboxQueue({ workerId: "restored", now: dueAt })).successes,
    1,
  );
  const third = await seedDue();
  assert.equal(third.scheduledJobsCount, 0);
  assert.equal(
    (await getUserDeliveryAudit("alice")).filter((a) => a.status === "SENT")
      .length,
    1,
  );
});
test("waiting candidates are not leased or charged while an earlier sink is blocked", async () => {
  await createReminderSubscription({
    userId: "alice",
    programSlug: "gsoc",
    milestoneId: "submit",
    milestoneLabel: "Submit",
    deadline: "2026-03-31T18:00:00Z",
    offsets: ["7d", "2d"],
    now: createdAt,
  });
  let release, enter;
  const gate = new Promise((resolve) => (release = resolve)),
    entered = new Promise((resolve) => (enter = resolve));
  const worker = processOutboxQueue({
    workerId: "serial",
    now: dueAt,
    deliverFn: async () => {
      enter();
      await gate;
      return true;
    },
  });
  try {
    await Promise.race([
      entered,
      worker.then(() => {
        throw Error("Worker ended before sink");
      }),
    ]);
    const waiting = getInMemoryOutboxJobs().find(
      (job) => job.status === "SCHEDULED",
    );
    assert.ok(waiting);
    assert.equal(waiting.attempts, 0);
    assert.equal(waiting.leaseId, null);
  } finally {
    release();
    await worker;
  }
});

test("process API fails closed without the local cron secret", async () => {
  let calls = 0;
  const route = sourceLoader({
    "@/lib/api": {
      apiError: (error, status) =>
        new Response(JSON.stringify({ error }), { status }),
      apiOk: (body, status) => new Response(JSON.stringify(body), { status }),
      privateNoStoreHeaders: () => ({}),
    },
    "@/lib/security": { safeLogError: () => {} },
    "@/lib/repositories/reminders": {
      processOutboxQueue: async () => {
        calls++;
        return { processed: 0, successes: 0, failures: 0 };
      },
    },
  })("src/app/api/reminders/process/route.ts");
  const previous = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal(
      (
        await route.POST(
          new Request("http://localhost/api/reminders/process", {
            method: "POST",
          }),
        )
      ).status,
      401,
    );
    process.env.CRON_SECRET = "local-test-secret";
    assert.equal(
      (
        await route.POST(
          new Request("http://localhost/api/reminders/process", {
            method: "POST",
            headers: { "x-cron-secret": "wrong" },
          }),
        )
      ).status,
      401,
    );
    assert.equal(calls, 0);
    assert.equal(
      (
        await route.POST(
          new Request("http://localhost/api/reminders/process", {
            method: "POST",
            headers: { "x-cron-secret": "local-test-secret" },
          }),
        )
      ).status,
      200,
    );
    assert.equal(calls, 1);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
