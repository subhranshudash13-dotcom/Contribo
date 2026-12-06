# Reminder lease contract

Claims use unique tokens even for the same worker name. Expired leases are reclaimable
while attempts remain. An expired final attempt becomes FAILED with a durable reason.
Completion requires the current unexpired token and active subscription revision and
deadline. Mongo transactions write both the job and subscription fence, serializing
with cancellation and deadline edits. Memory claims are published before async work.

One accepted SENT receipt uses the logical idempotency key. This does not guarantee
exactly-once email: a sink can succeed before a crash prevents recording completion.
No provider is added; the default local sink keeps existing acceptance behavior.

An owner can POST /api/user/reminders/jobs/{jobId}/recover to reset FAILED attempts.
Existing mutation authentication/origin checks apply. Recovery requires an unchanged
active subscription and future deadline and adds a RECOVERED audit entry. It cannot
reset sent, cancelled, superseded, foreign or expired reminders. Review failures before
explicit recovery; there is no automatic infinite retry.

Mongo transactions require a replica set; a single-node local replica is sufficient.
Before enabling workers, run node scripts/setup-reminder-indexes.mjs. Reconcile any
legacy duplicate keys first: the script fails instead of weakening uniqueness.
Missing legacy revisions mean zero; new subscriptions start at one. Configured Mongo
failures propagate instead of silently creating process-local jobs. Without a Mongo
URI, development storage is process-local and is not durable.

Run node --test tests/deadline-reminders-outbox.test.mjs. To test real transactions,
set REMINDER_TEST_MONGO_URI to a local replica URI and run
node --test tests/reminder-mongo.test.mjs. The suite creates and drops only a randomly
named reminder_test_* database and uses a local notification sink, without API keys.

Export the same MONGODB_URI and MONGODB_DB as the workers before running index setup;
the script intentionally does not load .env files. Database selection matches the app
(trimmed override, URI path, then contribo). It backfills a structured v2 logical key
while preserving old idempotency/receipt keys. Stop reminder writes during this migration
and reconcile legacy duplicate v2 tuples before enabling its unique index. New tuple
keys preserve exact account IDs and cannot collide through colon separators.
Resubscription and deadline restoration reactivate unsent obsolete jobs under the
current manageable subscription; accepted sends stay terminal. Failed jobs still
require explicit owner recovery. Counts report jobs actually scheduled.
CRON_SECRET is required for the process API; missing or incorrect credentials fail
closed. It is a locally chosen secret, not an external provider/API key. Queue batches
claim each candidate immediately before delivery, so waiting jobs consume no attempts.

The optional local tests/reminder-index-setup.test.mjs suite verifies trimmed database
selection, legacy receipt preservation and the unique logical-key index.
