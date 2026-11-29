# Preproduction operations — 29 November 2026

## Scope and release decision

This change supplies an executable, encrypted, retained logical-backup and isolated-restore job. It is not a production release or a claim that all seven acceptance gates are complete. The inspected application base is `63a266cfcc8c968a65e8b61237494f71ef8ad4a7`. The job records its own real deployment SHA at runtime; do not substitute the base SHA for the job SHA.

The only permitted project is `075e27d5-8edc-4ddd-8f27-a5eea3ef5d5a`, environment `49c49479-0810-491c-99cb-fc52ca547c04` (`staging`). Source databases are read through consistent, exported read-only snapshots. Each encrypted archive is uploaded to the existing staging bucket, fetched again, checked by SHA-256, authenticated and decrypted, then restored into a newly created random database. Restored table row hashes/counts and RLS flags must exactly match the exported snapshot. No live database is restored, dropped, cleaned or overwritten.

The backup job is separate from application rollout. A successful CI build is not successful storage readback or a hosted restore. Runtime `ELVORANCE_RETAINED_BACKUP` with `passed: true` and `ELVORANCE_BACKUP_CLEANUP` with `cleanupSucceeded: true` are required. Absence of either is failure, not success. Preserve the deployment ID, source SHA, run ID and manifest ciphertext hash outside ephemeral container logs.

## Deployment configuration

Use `infra/railway/retained-backup.Dockerfile`, no public domain, no volume, restart policy `NEVER`, one replica, and explicitly select the staging environment. Pin the source to the reviewed operational commit. Do not follow a mutable feature branch. This job does not require the application services to be ready and can run before additive migrations.

Reference existing protected variables; never copy their values into source, chat, logs, command arguments or artifacts:

| Variable                   | Protected source or non-secret value     |
| -------------------------- | ---------------------------------------- |
| `PGADMIN_URL`              | `${{staging-ops.PGADMIN_URL}}`           |
| `BACKUP_ENCRYPTION_KEY`    | `${{staging-ops.BACKUP_ENCRYPTION_KEY}}` |
| `BACKUP_ACCESS_KEY_ID`     | `${{staging-backups.ACCESS_KEY_ID}}`     |
| `BACKUP_SECRET_ACCESS_KEY` | `${{staging-backups.SECRET_ACCESS_KEY}}` |
| `BACKUP_ENDPOINT`          | `${{staging-backups.ENDPOINT}}`          |
| `BACKUP_BUCKET`            | `${{staging-backups.BUCKET}}`            |
| `BACKUP_REGION`            | `${{staging-backups.REGION}}`            |
| `ELVORANCE_ENVIRONMENT`    | `staging`                                |
| `STAGING_OPERATION`        | `retained-backup`                        |
| `BACKUP_RESTORE_REHEARSAL` | `new-isolated-databases`                 |

Railway supplies its project, environment and source revision identifiers. `SOURCE_REVISION` is only a fallback where the platform does not supply `RAILWAY_GIT_COMMIT_SHA`; it must be the job's actual immutable commit. Existing encryption material must remain available for the lifetime of retained archives. Never regenerate it to fix an input-validation failure.

## Backup and recovery boundary

The job refuses any unexpected database in the cluster and validates ownership of all seven application databases. It requires the Keycloak `realm` table in the expected `railway` database, rather than assuming an arbitrary database is the identity store. The standard empty `postgres` maintenance database is excluded. It bounds each source database and archive to 64 MiB; larger databases need a separately reviewed streaming/multipart design, not removal of the bound.

Objects have unique per-run keys under `elvorance/staging/<run-id>/`. AES-256-GCM uses a fresh 96-bit nonce for every object and authenticated context binding project, environment, database and run. The encrypted manifest records each object's context, hashes and source table metadata. The final sanitized report provides the manifest key and its context. S3 uses signed-payload SigV4 over HTTPS, an exact bucket/endpoint allowlist, bounded reads, and redirect refusal. The signer is checked against the public AWS S3 signature vector with a synthetic access-key ID.

Restore destinations are exclusively `elvorance_restore_<12-hex>_<domain>`, created by this invocation. Source names can never match. Restore uses explicit `--dbname`, one transaction, `--exit-on-error` and no ACL restoration. Cleanup drops only databases this invocation successfully created and never uses FORCE. Any cleanup failure is reported and fails the job. A cluster-side abandoned rehearsal database blocks later runs until a human verifies its provenance; the tool never silently deletes an unknown database.

This proves individual retained logical archives and same-cluster isolated restoration. It does **not** prove atomic cross-service snapshots, broker queue restoration, PITR, cross-region disaster recovery, an approved RPO/RTO, key escrow, immutable retention or a production backup policy. No archive deletion or retention policy is introduced by this change. A schedule is a separate live configuration and must be recorded with its effective cadence and operating owner.

## Staging rollout and rollback

Before a rollout, preserve live service/deployment IDs and source SHAs, run this backup, and verify both successful retention and cleanup. Read the migration list and retain applied migration checksums. Roll out compatible consumers before producers, preserving the existing broker queues/outbox records. Pin application services and web bundles to the same reviewed application candidate. Never disable readiness or mandatory publication acknowledgements to obtain green deployment status.

Rollback means restoring the previous reviewed **application build** only when it is compatible with additive schema/event changes. Do not run reverse SQL or restore a database in place automatically. A database incident uses a new isolated restore target and an explicitly approved cutover after reconciliation. No production service, DNS, store submission or production database operation is authorized by this document.

## Remaining independent gates

Repository administration access is needed to enforce `FULL-CI / required` and qualified review requirements. CODEOWNERS listing the author is not independent approval. Physical Android/iOS device runs require actual devices or an authorized real-device service and genuine protected signing material. Neither simulator artifacts nor this operations job satisfy those requirements. Keep the final release decision NO-GO until the exact integrated candidate has all required engineering, product, hosted, device and operational evidence and owner sign-off.

## Initial CI findings and correction

Initial PR25 head `a880f2e…` is retained as a failed verification attempt. CodeQL
reported `js/file-system-race` for the path `stat`/`readFile` pair. The correction
opens one descriptor (no symlink following), verifies a regular file, and enforces
the 64 MiB limit throughout reads; a new cross-platform regression verifies exact
size, oversize, invalid limit, directory and absent-file refusal. The Sprint09
traceability matrix is regenerated from the reviewed current inventory, without
changing feature-acceptance statuses or debt ceilings.

The initial visual repeat failed on eight rounded-border pixels on
`rep-messages-390.png` (maximum RGB delta 3), despite unchanged application code.
The screenshots and failure are retained. The capture now requests CPU
rasterization and completed compositor stages, identically for baseline,
candidate and repeat. No pixel tolerance, baseline image, route, screenshot,
accessibility rule or acceptance requirement was relaxed. Six separate local
Chromium captures of that route were byte-identical; all 18 existing Python
visual-gate regressions passed. The full exact-source CI rerun, not these local
checks, remains authoritative. This screenshot profile is not GPU/device testing.

Primary rendering references: Chromium `components/viz/common/switches.cc`
(`run-all-compositor-stages-before-draw`) and `gpu/config/gpu_switches.cc`
(`disable-gpu-rasterization`).

Backup snapshot and advisory-lock queries use dedicated PostgreSQL connections,
kept open for their complete scope. A pool's idle eviction must not invalidate an
exported snapshot or release the job lock during object upload. Connection failure
is fail-closed, not a reconnect/retry on another session.
