# P07 private-file safety — implementation and unclosed acceptance gates

This work strengthens the existing delivery store rather than replacing the delivery,
identity or revision model. It does not activate OTP, deploy infrastructure, authorize
production, set a legally approved retention period, or close P07/P01–P10.

## Enforced behavior

A configured private S3 store now requires `DELIVERY_ARTIFACT_SCAN_HOST`, with optional
`DELIVERY_ARTIFACT_SCAN_PORT` (3310) and `DELIVERY_ARTIFACT_SCAN_TIMEOUT_MS` (3000).
Missing/partial configuration fails startup. There is no environment-specific scan
bypass. Memory adapters remain test-only and do not establish hosted-file acceptance.

The scanner receives bounded bytes through ClamAV `zINSTREAM`, not filenames, object
keys, customer metadata, tenant IDs, credentials or URLs. Only loopback addresses and
one private `*.railway.internal` service hostname are accepted. This namespace check
is not proof of network isolation: **clamd TCP has no authentication or encryption**.
The deployed scanner must have no public ingress and must be restricted to the
approved isolated environment. Verify that property using actual infrastructure.

Every upload must return an exact clean verdict before any object write. Every read,
including a historical object, is scanned again before bytes leave the service.
Truncated, multiple, oversized or unknown verdicts, a stopped scanner, overload and
absolute-deadline expiry fail closed. There is no clean-verdict cache. Four active
scans per process and a 512 KiB file bound limit local resource use; capacity and
latency under real workloads remain unmeasured. Caller mutations cannot change the
byte snapshot between scan and storage. Scanner diagnostic text is not exposed.

Existing role/tenant/owner, optimistic-version, revision/history, idempotency and
checksum controls remain in place. A failed scan neither writes an object nor commits
an uploaded file. A rejected download does not delete accepted history. Existing
replacement-write compensation still operates; a later commit/deletion failure can
leave a private orphan, not a successful revision or an atomic distributed transaction.

A clean malware verdict is not a guarantee of harmless content, full PDF structural
validation, proof that a person read a file, or provider/signature-freshness acceptance.
The scanner's production profile must enable PDF scanning and reject encrypted or
limit-exceeded inputs rather than returning an unscanned success. Verify its actual
engine version, loaded official signatures, update path and an approved freshness
threshold. These are deployment gates, not assumptions from the adapter's unit tests.

## Retention policy: decisions required before production

No duration was approved in the supplied release scope. No retention period is invented
here, no bucket lifecycle is changed, and no new destructive cleanup worker is enabled.
Accepted current files and revision-history files remain referenced and are not deleted
by this repair. Rejected upload bytes are never stored. This preservation behavior is
not a completed retention/erasure policy.

The release owner must approve a versioned policy for current deliverables, revision
history, failed-write orphans, security/audit logs and backups. For each class record
scope, retention trigger/duration, hold rules, permitted deleter, erasure requests,
backup treatment and deletion evidence. Hold/retention decisions must be tenant-bound.
An expired creation time alone must never authorize deletion of a referenced file.

Orphan cleanup requires a complete current-and-history reference scan from the owning
delivery service, an approved grace interval covering uncertain transactions/retries,
provider-bound immutable object identity, a reviewed dry run and explicit authorization.
Incomplete references, unknown policy, a hold or a concurrent change must deny deletion.
Do not apply a blanket S3 TTL to the `v1/` prefix: it also contains accepted history.
The retained-backup bucket is separate and must not be used for delivery cleanup.

## Verification

`npm run test:delivery:scanner` requires an explicitly disposable Linux CI environment
and a real installed `/usr/sbin/clamd`. It creates its own loopback daemon, temporary
configuration and a harmless locally authored SHA-256 signature, then tests clean
bytes, detection, the actual delivery HTTP handlers, and daemon outage. Only its own
child process and temporary files are cleaned up. No real malware or external customer
file is needed. Its signature is synthetic, its authentication/storage fixtures are
synthetic/in-memory, and it cannot establish official-signature or hosted acceptance.

The Linux FULL-CI contract adds this command as a **mandatory counted gate**. The report
and TAP log bind to the exact source SHA and run attempt; no previous lane, zero test
count, skip, simulated daemon or missing result can substitute for this command.
Existing mandatory native, identity, browser, broker and PostgreSQL gates are retained.
Changes to the CI contract still require independent CODEOWNERS review.

Protocol/handler regressions separately exercise framing, malformed/combined verdicts,
size/timeout/cancellation/concurrency, private destination validation, configuration,
byte snapshots, role/owner denial, failed-write retry and prevention of byte disclosure.

## Hosted release acceptance and rollback

Before deploying this candidate, provision an approved private scanner and its signature
updates; inject only the reviewed hostname/port/deadline. Existing S3 deployments will
fail startup without that configuration. This change must not be silently promoted to
an existing environment. Observe real scanner readiness and fresh signature evidence;
a healthy database/broker endpoint alone does not establish file-service readiness.

Use the same reviewed source across Admin, Client, Representative and backend. Prove:
real OIDC login; private S3 upload and unauthorized direct-download denial; owning-client
download/review; requested PDF revision/history; completion; foreign tenant/owner denial;
scanner outage; object-store outage; and recovery without duplicate revisions or lost
history. Record actual storage/network/engine policy and receipt evidence without secrets.

An unavailable scanner blocks file operations. Keep affected operations unavailable
until the approved scanner/gate recovers; do not make an unscanned fallback the rollback
strategy. Preserve databases, object references, histories and backups. No production
or infrastructure mutation is performed merely by passing CI.

References for protocol/configuration, not hosted acceptance:

- https://docs.clamav.net/manual/Usage/ClamdProtocol.html
- https://docs.clamav.net/manual/Usage/Scanning.html
- https://docs.clamav.net/manual/Signatures/HashSignatures.html
