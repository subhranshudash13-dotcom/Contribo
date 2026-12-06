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
