/** Account-scoped reminder persistence. Configured Mongo failures never fork into memory. */
import type { ClientSession, Db, Filter } from "mongodb";
import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import type {
  ReminderSubscription,
  ReminderOutboxJob,
  ReminderDeliveryAuditRecord,
  ReminderOffset,
} from "../reminders/types";
import {
  generateOutboxJobsForSubscription,
  reconcileSubscriptionJobs,
  leaseDueJobs,
  executeOutboxJob,
  ownsReminderLease,
} from "../reminders/scheduler";

const memorySubscriptions = new Map<string, ReminderSubscription>();
const memoryOutbox = new Map<string, ReminderOutboxJob>();
const memoryAudit = new Map<string, ReminderDeliveryAuditRecord>();
const SUBS = "reminder_subscriptions",
  JOBS = "reminder_outbox",
  AUDIT = "reminder_delivery_audit";

async function database(): Promise<Db | null> {
  try {
    return await getDb();
  } catch (error) {
    if (process.env.MONGODB_URI?.trim()) throw error;
    return null;
  }
}
async function atomic<T>(
  db: Db,
  operation: (session: ClientSession) => Promise<T>,
): Promise<T> {
  return db.client.withSession((session) =>
    session.withTransaction(() => operation(session)),
  );
}
const revisionFilter = (revision = 0) =>
  revision === 0
    ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] }
    : { revision };
const auditFor = (
  job: ReminderOutboxJob,
  now: Date,
  expiredToken = job.leaseId ?? job.updatedAt,
): ReminderDeliveryAuditRecord => ({
  id: `expired:${job.id}:${expiredToken}`,
  jobId: job.id,
  userId: job.userId,
  programSlug: job.programSlug,
  milestoneId: job.milestoneId,
  offset: job.offset,
  status: "FAILED",
  timestamp: now.toISOString(),
  errorSummary: job.lastError,
});
async function persistAudit(
  db: Db,
  record: ReminderDeliveryAuditRecord,
  session: ClientSession,
) {
  const id = record.id;
  await db
    .collection<ReminderDeliveryAuditRecord & { _id: string }>(AUDIT)
    .updateOne(
      { _id: id },
      { $setOnInsert: { ...record, _id: id } },
      { upsert: true, session },
    );
}
async function scheduleJob(
  db: Db | null,
  candidate: ReminderOutboxJob,
  session?: ClientSession,
): Promise<boolean> {
  const identity = {
    userId: candidate.userId,
    programSlug: candidate.programSlug,
    milestoneId: candidate.milestoneId,
    offset: candidate.offset,
    deadline: candidate.deadline,
  };
  const existing = db
    ? await db
        .collection<ReminderOutboxJob>(JOBS)
        .findOne(
          { $or: [{ logicalKeyV2: candidate.logicalKeyV2 }, identity] },
          { session },
        )
    : [...memoryOutbox.values()].find(
        (job) =>
          job.logicalKeyV2 === candidate.logicalKeyV2 ||
          (job.userId === candidate.userId &&
            job.programSlug === candidate.programSlug &&
            job.milestoneId === candidate.milestoneId &&
            job.offset === candidate.offset &&
            Date.parse(job.deadline) === Date.parse(candidate.deadline)),
      );
  if (existing?.status === "SENT") return false;
  const terminal = existing?.status === "FAILED";
  const job: ReminderOutboxJob = {
    ...candidate,
    id: existing?.id ?? candidate.id,
    // Preserve old receipt identity while migrating the unambiguous logical key.
    idempotencyKey: existing?.idempotencyKey ?? candidate.idempotencyKey,
    createdAt: existing?.createdAt ?? candidate.createdAt,
    attempts:
      existing && ["SCHEDULED", "LEASED", "FAILED"].includes(existing.status)
        ? existing.attempts
        : 0,
    ...(terminal
      ? { status: "FAILED" as const, lastError: existing!.lastError }
      : {}),
  };
  if (db)
    await db
      .collection<ReminderOutboxJob>(JOBS)
      .updateOne({ id: job.id }, { $set: job }, { upsert: true, session });
  else memoryOutbox.set(job.id, job);
  return !terminal;
}

export function resetRemindersMemoryStore(): void {
  memorySubscriptions.clear();
  memoryOutbox.clear();
  memoryAudit.clear();
}

export async function createReminderSubscription(params: {
  userId: string;
  programSlug: string;
  milestoneId: string;
  milestoneLabel: string;
  deadline: string;
  offsets: ReminderOffset[];
  notificationChannel?: "in_app" | "email";
  now?: Date;
}): Promise<{
  subscription: ReminderSubscription;
  scheduledJobsCount: number;
}> {
  const now = params.now || new Date();
  const subscription: ReminderSubscription = {
    id: `sub_${randomUUID()}`,
    userId: params.userId,
    programSlug: params.programSlug,
    milestoneId: params.milestoneId,
    milestoneLabel: params.milestoneLabel,
    deadline: params.deadline,
    offsets: [...new Set(params.offsets)],
    notificationChannel: params.notificationChannel || "in_app",
    status: "active",
    revision: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  const jobs = generateOutboxJobsForSubscription(subscription, now);
  const db = await database();
  let scheduledJobsCount = 0;
  if (db)
    scheduledJobsCount = await atomic(db, async (session) => {
      await db
        .collection<ReminderSubscription>(SUBS)
        .insertOne(subscription, { session });
      let count = 0;
      for (const job of jobs) if (await scheduleJob(db, job, session)) count++;
      return count;
    });
  else {
    memorySubscriptions.set(subscription.id, subscription);
    for (const job of jobs)
      if (await scheduleJob(null, job)) scheduledJobsCount++;
  }
  return { subscription: structuredClone(subscription), scheduledJobsCount };
}

export async function getUserSubscriptions(
  userId: string,
): Promise<ReminderSubscription[]> {
  const db = await database();
  if (db)
    return db
      .collection<ReminderSubscription>(SUBS)
      .find({ userId })
      .sort({ createdAt: -1 })
      .toArray();
  return structuredClone(
    [...memorySubscriptions.values()]
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  );
}

export async function cancelReminderSubscription(
  userId: string,
  subscriptionId: string,
  now = new Date(),
): Promise<{ success: boolean; error?: string }> {
  const db = await database();
  const cancel = {
    status: "CANCELLED" as const,
    leaseId: null,
    leasedUntil: null,
    updatedAt: now.toISOString(),
  };
  if (db)
    return atomic(db, async (session) => {
      const result = await db.collection(SUBS).updateOne(
        { id: subscriptionId, userId },
        {
          $set: { status: "cancelled", updatedAt: now.toISOString() },
          $inc: { revision: 1 },
        },
        { session },
      );
      if (!result.matchedCount)
        return {
          success: false,
          error: "Subscription not found or unauthorized",
        };
      await db
        .collection(JOBS)
        .updateMany(
          { subscriptionId, status: { $in: ["SCHEDULED", "LEASED"] } },
          { $set: cancel },
          { session },
        );
      return { success: true };
    });
  const sub = memorySubscriptions.get(subscriptionId);
  if (!sub || sub.userId !== userId)
    return { success: false, error: "Subscription not found or unauthorized" };
  sub.status = "cancelled";
  sub.revision = (sub.revision ?? 0) + 1;
  sub.updatedAt = now.toISOString();
  for (const job of memoryOutbox.values())
    if (
      job.subscriptionId === subscriptionId &&
      ["SCHEDULED", "LEASED"].includes(job.status)
    )
      Object.assign(job, cancel);
  return { success: true };
}

export async function updateMilestoneDeadline(params: {
  userId: string;
  programSlug: string;
  milestoneId: string;
  newDeadline: string;
  now?: Date;
}): Promise<{ reconciledCount: number }> {
  const now = params.now || new Date(),
    db = await database();
  if (!Number.isFinite(Date.parse(params.newDeadline)))
    throw new Error("Invalid deadline");
  const filter = {
    userId: params.userId,
    programSlug: params.programSlug,
    milestoneId: params.milestoneId,
    status: "active" as const,
  };
  const update = async (session?: ClientSession) => {
    const sub = db
      ? await db
          .collection<ReminderSubscription>(SUBS)
          .findOne(filter, { session })
      : [...memorySubscriptions.values()].find(
          (s) =>
            s.userId === params.userId &&
            s.programSlug === params.programSlug &&
            s.milestoneId === params.milestoneId &&
            s.status === "active",
        );
    if (!sub || sub.deadline === params.newDeadline)
      return { reconciledCount: 0 };
    const revised = {
      ...sub,
      deadline: params.newDeadline,
      revision: (sub.revision ?? 0) + 1,
      updatedAt: now.toISOString(),
    };
    const existing = db
      ? await db
          .collection<ReminderOutboxJob>(JOBS)
          .find({ subscriptionId: sub.id }, { session })
          .toArray()
      : [...memoryOutbox.values()].filter((j) => j.subscriptionId === sub.id);
    const { supersededJobIds, newJobs } = reconcileSubscriptionJobs(
      existing,
      revised,
      now,
    );
    if (db) {
      await db.collection(SUBS).updateOne(
        { id: sub.id },
        {
          $set: {
            deadline: revised.deadline,
            revision: revised.revision,
            updatedAt: revised.updatedAt,
          },
        },
        { session },
      );
      await db.collection(JOBS).updateMany(
        {
          id: { $in: supersededJobIds },
          status: { $in: ["SCHEDULED", "LEASED"] },
        },
        {
          $set: {
            status: "SUPERSEDED",
            leaseId: null,
            leasedUntil: null,
            updatedAt: now.toISOString(),
          },
        },
        { session },
      );
    } else {
      memorySubscriptions.set(sub.id, revised);
      for (const id of supersededJobIds)
        Object.assign(memoryOutbox.get(id)!, {
          status: "SUPERSEDED",
          leaseId: null,
          leasedUntil: null,
          updatedAt: now.toISOString(),
        });
    }
    let reconciledCount = 0;
    for (const job of newJobs)
      if (await scheduleJob(db, job, session)) reconciledCount++;

    return { reconciledCount };
  };
  return db ? atomic(db, update) : update();
}

export async function getUserDeliveryAudit(
  userId: string,
): Promise<ReminderDeliveryAuditRecord[]> {
  const db = await database();
  if (db)
    return db
      .collection<ReminderDeliveryAuditRecord>(AUDIT)
      .find({ userId })
      .sort({ timestamp: -1 })
      .limit(50)
      .toArray();
  return structuredClone(
    [...memoryAudit.values()]
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 50),
  );
}

/** Explicit owner recovery; never resets a sent reminder or an obsolete subscription. */
export async function recoverFailedReminder(
  userId: string,
  jobId: string,
  now = new Date(),
): Promise<boolean> {
  const db = await database();
  const recover = async (session?: ClientSession) => {
    const job = db
      ? await db
          .collection<ReminderOutboxJob>(JOBS)
          .findOne({ id: jobId, userId, status: "FAILED" }, { session })
      : memoryOutbox.get(jobId);
    if (!job || job.userId !== userId || job.status !== "FAILED") return false;
    const sub = db
      ? await db
          .collection<ReminderSubscription>(SUBS)
          .findOne({ id: job.subscriptionId, userId }, { session })
      : memorySubscriptions.get(job.subscriptionId);
    if (
      !sub ||
      sub.status !== "active" ||
      sub.deadline !== job.deadline ||
      (sub.revision ?? 0) !== (job.subscriptionRevision ?? 0) ||
      Date.parse(job.deadline) <= now.getTime()
    )
      return false;
    const fields = {
      status: "SCHEDULED" as const,
      attempts: 0,
      scheduledFor: now.toISOString(),
      leaseId: null,
      leasedUntil: null,
      lastError: null,
      updatedAt: now.toISOString(),
    };
    const recoveryAudit: ReminderDeliveryAuditRecord = {
      ...auditFor(job, now),
      id: `recovery:${randomUUID()}`,
      status: "RECOVERED",
      errorSummary: null,
    };
    if (db) {
      await db
        .collection(SUBS)
        .updateOne({ id: sub.id }, { $inc: { deliveryFence: 1 } }, { session });
      const result = await db
        .collection(JOBS)
        .updateOne(
          { id: jobId, userId, status: "FAILED" },
          { $set: fields },
          { session },
        );
      if (result.modifiedCount) await persistAudit(db, recoveryAudit, session!);
      return result.modifiedCount === 1;
    }
    Object.assign(job, fields);
    memoryAudit.set(recoveryAudit.id, recoveryAudit);
    return true;
  };
  return db ? atomic(db, recover) : recover();
}

export async function processOutboxQueue(params: {
  workerId: string;
  leaseDurationMs?: number;
  limit?: number;
  now?: Date;
  deliverFn?: (job: ReminderOutboxJob) => Promise<boolean>;
}): Promise<{ processed: number; successes: number; failures: number }> {
  const duration = params.leaseDurationMs ?? 30000,
    limit = params.limit ?? 20;
  if (
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error("Invalid worker limits");
  const start = Date.now(),
    epoch = (params.now || new Date()).getTime();
  const clock = () => new Date(epoch + Date.now() - start);
  const db = await database();
  const availability: Filter<ReminderOutboxJob> = {
    $or: [
      { status: "SCHEDULED" },
      { status: "LEASED", leasedUntil: { $lte: clock().toISOString() } },
    ],
  };
  const candidates = db
    ? await db
        .collection<ReminderOutboxJob>(JOBS)
        .find({
          ...availability,
          scheduledFor: { $lte: clock().toISOString() },
        })
        .sort({ scheduledFor: 1, id: 1 })
        .limit(limit)
        .toArray()
    : [...memoryOutbox.values()]
        .filter(
          (job) =>
            Date.parse(job.scheduledFor) <= clock().getTime() &&
            (job.status === "SCHEDULED" ||
              (job.status === "LEASED" &&
                !!job.leasedUntil &&
                Date.parse(job.leasedUntil) <= clock().getTime())),
        )
        .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor))
        .slice(0, limit);
  let processed = 0,
    successes = 0,
    failures = 0;
  for (const candidate of candidates) {
    let claim: ReminderOutboxJob | null = null;
    if (db)
      claim = await atomic(db, async (session) => {
        const previous = await db
          .collection<ReminderOutboxJob>(JOBS)
          .findOne({ id: candidate.id }, { session });
        if (!previous) return null;
        const now = clock(),
          result = leaseDueJobs([previous], params.workerId, duration, now, 1),
          updated = result.remaining[0];
        if (
          !result.leased.length &&
          !(updated.status === "FAILED" && previous.status !== "FAILED")
        )
          return null;
        const changed = await db
          .collection(JOBS)
          .updateOne(
            {
              id: previous.id,
              status: previous.status,
              leaseId: previous.leaseId,
              attempts: previous.attempts,
            },
            {
              $set: {
                status: updated.status,
                leaseId: updated.leaseId,
                leasedUntil: updated.leasedUntil,
                attempts: updated.attempts,
                lastError: updated.lastError,
                updatedAt: updated.updatedAt,
              },
            },
            { session },
          );
        if (!changed.modifiedCount) return null;
        if (updated.status === "FAILED") {
          await persistAudit(
            db,
            auditFor(updated, now, previous.leaseId ?? previous.updatedAt),
            session,
          );
          return null;
        }
        return updated;
      });
    else {
      const previous = memoryOutbox.get(candidate.id);
      if (!previous) continue;
      const now = clock(),
        result = leaseDueJobs([previous], params.workerId, duration, now, 1),
        updated = result.remaining[0];
      memoryOutbox.set(updated.id, updated);
      if (updated.status === "FAILED" && previous.status !== "FAILED") {
        const audit = auditFor(
          updated,
          now,
          previous.leaseId ?? previous.updatedAt,
        );
        memoryAudit.set(audit.id, audit);
      }
      claim = result.leased[0] ?? null;
    }
    if (!claim) continue;
    const current = db
      ? await db.collection<ReminderOutboxJob>(JOBS).findOne({ id: claim.id })
      : memoryOutbox.get(claim.id);
    const sub = db
      ? await db
          .collection<ReminderSubscription>(SUBS)
          .findOne({ id: claim.subscriptionId })
      : memorySubscriptions.get(claim.subscriptionId);
    if (!ownsReminderLease(current, claim, sub, clock())) continue;
    const completed = await executeOutboxJob(
      claim,
      params.deliverFn || (async () => true),
      clock(),
    );
    completed.job.updatedAt = clock().toISOString();
    const record = completed.auditRecord;
    record.id =
      completed.job.status === "SENT"
        ? `receipt:${claim.idempotencyKey}`
        : `attempt:${claim.leaseId}`;
    const accept = async (session?: ClientSession) => {
      const live = db
        ? await db
            .collection<ReminderOutboxJob>(JOBS)
            .findOne({ id: claim.id }, { session })
        : memoryOutbox.get(claim.id);
      const subscription = db
        ? await db
            .collection<ReminderSubscription>(SUBS)
            .findOne({ id: claim.subscriptionId }, { session })
        : memorySubscriptions.get(claim.subscriptionId);
      if (!ownsReminderLease(live, claim, subscription, clock())) return false;
      if (db) {
        // Write the subscription too: cancellation/deadline edits must conflict with this transaction.
        const fence = await db.collection(SUBS).updateOne(
          {
            id: subscription!.id,
            status: "active",
            deadline: claim.deadline,
            ...revisionFilter(claim.subscriptionRevision),
          },
          { $inc: { deliveryFence: 1 } },
          { session },
        );
        if (!fence.matchedCount) return false;
        const fields = { ...completed.job };
        const result = await db.collection(JOBS).updateOne(
          {
            id: claim.id,
            status: "LEASED",
            leaseId: claim.leaseId,
            leasedUntil: { $gt: clock().toISOString() },
          },
          { $set: fields },
          { session },
        );
        if (!result.modifiedCount) return false;
        await persistAudit(db, record, session!);
      } else {
        memoryOutbox.set(claim.id, completed.job);
        memoryAudit.set(record.id, record);
      }
      return true;
    };
    if (db ? await atomic(db, accept) : await accept()) {
      processed++;
      if (completed.job.status === "SENT") successes++;
      else failures++;
    }
  }
  return { processed, successes, failures };
}

/** Detached snapshots so callers cannot bypass leases by mutating stored records. */
export function getInMemoryOutboxJobs(): ReminderOutboxJob[] {
  return structuredClone([...memoryOutbox.values()]);
}
