# P07 delivery review repair — scoped implementation, not sprint closure

## Scope and provenance

Base: `bc4712b0925f639541ab77e4d0abbef302919418` on `main`.
This change addresses the two concrete P07 blockers: a text-only deliverable could
not be reviewed in the live client UI, and a requested PDF-only revision could not
be resubmitted without inventing a text change. It preserves the service boundaries,
existing identity entry points, migrations and public text-revision contract.
It does not activate OTP, deploy infrastructure, authorize production, or close P07.

## Implemented behavior

- The live client displays the actual deliverable content, title, revision, state
  and feedback. Text-only and PDF-backed pending deliverables share explicit consent
  and the same owning-client review API. Incomplete review data and invalid or stale
  file metadata fail closed; content is escaped and only credential-free HTTPS links
  are rendered. Non-client roles do not receive the review form.
- The admin's existing private-PDF operation also supports `changes_requested`.
  The caller passes the currently observed project `expectedVersion` and deliverable
  `revision`, not a guessed new revision. Changed bytes create one pending revision
  while preserving text, URL and the previous revision/file metadata in history.
- Renaming an unchanged PDF cannot manufacture a new revision. Pending attached,
  approved and completed records cannot be overwritten. Older review versions,
  unauthorized roles, non-owners and other tenants remain rejected.
- An upload/persistence failure cannot report an accepted revision. Existing
  compensation removes the newly stored object when the document replacement fails.
  This is not a distributed storage transaction: a later database commit failure or
  failed deletion can leave a private immutable orphan, requiring operational cleanup.
- `POST .../deliverables/{deliverableId}/revise` remains the text/URL revision path.
  Its original frozen OpenAPI contract is unchanged. File-only changes use the
  documented sibling `/file` endpoint; the revision-construction helper is shared.

## Tests and evidence boundaries

The targeted suite contains 23 tests: the 11 retained delivery/admin tests plus
12 new tests covering the two repaired journeys, explicit consent, rendered-content
escaping, stale metadata, tenant/role rejection, idempotent and concurrent retries,
unchanged-file rejection, storage failure, replacement-write compensation and
isolation from shared test-identity mutations.

A red/green check ran the initial 22-test suite with the original four production files:
13 passed and 9 failed. With the repair, all 22 passed with no skips. This proves
regression sensitivity, not production readiness. Backend tests use actual Fastify
handlers with test authentication and memory persistence; the UI test mounts the
real workspace in JSDOM and calls those handlers through its injected fetch transport.
It does not claim a browser/Keycloak/S3 acceptance run.

Two additional scenarios are wired into the existing disposable PostgreSQL test:
text-only approval/completion and durable concurrent PDF revision/replay with
version and ownership rejection. They must execute on PostgreSQL in the final-head
Linux CI lane. Local runs without the database cannot satisfy that gate. The first remote run
correctly rejected a fixture client after an earlier lifecycle test changed the
shared identity binding; the delivery fixture now captures an isolated identity
matrix, with a regression test. Authorization rules were not relaxed.

Run the existing commands, without suppressions or raised quality/debt thresholds:

```sh
npm ci
npm run verify
npm run inventory:check
npm run check:format
npm run test:identity:auth
```

The generated source-bound inventories and reviewed semantic bindings are updated
for the extracted renderer, live submit/download dispatch and admin upload route.
No test, contract baseline, quality baseline or debt baseline is weakened.

## Remaining acceptance gates

Full CI must pass on the final remote SHA, with an independent review. P07 still
requires the hosted admin/client/representative journey, real OIDC and private object
storage failure/recovery evidence, file scanning/retention policy, and device/browser
acceptance. Other P01–P10 work and `main` protection are not completed by this repair.
A green source build is not permission to merge an unfinished sprint or deploy.
