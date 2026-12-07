# PR #33 — CI repair and integration boundary

## Scope and provenance

Repair starting revision: `d08c061d253708ce70f041a79dc60074fe02ad86` on `feat/identity-otp-reference`.
Initial target base: `f732b013508d139b07806478f6fee96cf86a7865` on `main`.
Reconciled target base: `a60f7a2159aae5ecfbaaacbd6d634aba713f6f99`; see the integration update below.

This change repairs the existing inactive OTP foundation. It does not activate a new authentication system, register the new schema, replace OIDC, contact real delivery recipients, change deployment settings or complete the original end-to-end feature. See [the implementation and activation gates](IDENTITY-OTP-IMPLEMENTATION.md).

## Confirmed original failures

The original FULL-CI run `47743370120` failed the Linux and Windows project lanes because committed production inventories no longer matched the source after the new identity files were added. The aggregate gate correctly failed as a consequence. Regenerating the inventory exposed 35 new non-null assertions above the existing debt baseline; simply regenerating JSON was therefore not sufficient.

The original Enterprise UX run `47743370207` passed its candidate layout, accessibility and interaction checks but failed repeat capture comparison for `rep-messages-390.png`. Fourteen pixels differed by up to three RGB levels. The gate permits at most sixteen pixels with a maximum one-level difference; those limits were not changed. Baseline-versus-candidate portable comparisons reported no changes.

## Implemented repairs

### Explicit validation instead of additional type-safety debt

Replaced the 35 introduced non-null assertions with explicit runtime validation, stable snapshots of challenge/settings state, or test assertions that prove fixture and DOM values exist. The subject parser checks both captures before returning. The GREEN-API transport validates one configuration snapshot before constructing authenticated URLs or making requests. Delivery processing rejects missing encrypted material. The test runner uses `path.basename` rather than an asserted array element for portable filenames.

Three additional backend tests cover malformed account subjects, missing encrypted delivery payloads and invalid transport configuration without network side effects. Existing identity tests remain enabled; the suite now contains 32 tests.

### Inventory regenerated from reviewed source

Regenerated the six derived production inventory outputs rather than changing the inventory generator or its quality/debt baseline. Added 28 source-fingerprinted semantic annotations for local presentation callbacks, injected API ports, host navigation and lifecycle wrappers. These annotations have evidence paths, do not invent HTTP endpoints, do not declare working backend integration and do not clear test debt. The existing semantic-binding tests validate the annotations against the current source.

Reviewed inventory source digest: `d3babc61bea2fb829800c7a059d8c2a5edf4b4a025a96cdb6d66794f11760155`.
The generated output checksums were independently reproduced in the clean publication runner.

### Bounded screenshot stabilization, not relaxed acceptance

Both capture scripts now wait for loaded fonts and require two consecutive pixel-identical captures, within six attempts. Unstable or corrupt captures fail without preserving a stale screenshot. The helper does not consult the reference image, mask pixels, alter page content, change browser flags, increase tolerances or replace approved baselines. `visual_compare.py` and its acceptance tests are unchanged.

Five new tests cover consecutive-frame stability, rejecting even one-level alternating changes, dimension changes, corrupt image output and an invalid one-attempt limit. The cross-run pixel gate remains authoritative after stabilization.

## Original verification before reconciling current main

Local execution used the source-bound CI dependency archive and Node.js `24.22.1`:

- `npm run verify`: passed. This includes TypeScript, import boundaries, application/service builds, the full test command, design parity and the seven existing regression suites.
- Full local test command: 523 tests, 522 passed, one PostgreSQL-dependent test skipped, zero failures. This local result is not a substitute for the PostgreSQL CI lanes.
- `npm run test:identity:auth`: 32 passed, zero failures.
- `npm run check:format` and inventory drift/debt checks: passed.
- Semantic-binding regression tests: 27 passed, zero failures.
- Python UX helper and comparator tests: 23 passed, zero failures.
- Independent Chromium captures of all 21 representative portable routes at width 390: 21 exact pixel matches between runs. This targeted local capture run did not execute axe accessibility checks and does not prove live OTP delivery.

[The isolated publication run](https://github.com/baraabd/Elvorance-Enterprise/actions/runs/47760968204) applies only the SHA-256-verified reviewed patch, reproduces the six inventory checksums, and reruns clean installation, inventory, TypeScript, boundaries, the 32 identity tests and formatting before creating a result commit. The publication workflow is confined to a separate authoring branch and is not included in the proposed merge tree.

## Final-revision merge gate

The publication run and local results are not the complete PR acceptance result. The actual final-revision FULL-CI, Enterprise UX, identity OTP, isolated acceptance, Sprint 09 QA and hosted-tooling checks must all finish successfully before merging. Verify the current PR head and base, unresolved review feedback and conflict status; merge with an expected-head SHA. Do not override failed or pending checks. Revision-specific run links and the actual merge result are recorded in [PR #33](https://github.com/baraabd/Elvorance-Enterprise/pull/33), not inferred from this report.

Integration of this PR, when those checks pass, is limited to the inactive foundation. Production HTTP/OIDC integration, real session revocation, actual application mounting, CRM provisioning acknowledgement, registered PostgreSQL migration, delivery-worker operations and real email/WhatsApp end-to-end acceptance remain open activation gates. They must not be checked off merely because this repair is merged.

## Integration update after main advanced

During repair, main was found to have advanced by 25 commits to `a60f7a2159aae5ecfbaaacbd6d634aba713f6f99`. The reconciliation retains both histories and all intervening backend, client, staging, delivery and workflow changes. Eight textual conflict files were resolved: six overlapping inventory/semantic files, the root package manifest and the generated design-parity report. All six derived inventory outputs were regenerated from the combined source instead of selecting a stale branch copy. The semantic decisions were merged by feature ID with explicit conflict rejection.

The dependency resolution preserves main's AWS SDK `3.1183.0`, the identity dependencies and the existing audited `cross-spawn`/`minimatch` fixes. Clean installation, `npm audit --audit-level=low`, TypeScript, boundaries, inventory and the 32 identity tests passed in [the isolated reconciliation runner](https://github.com/baraabd/Elvorance-Enterprise/actions/runs/47762425412). Its generated inventory checksums matched the locally reviewed combined source. An initial publication-only whitespace check flagged two pre-existing Markdown hard breaks from main; the publication check was corrected to compare this PR's delta against current main, without altering those unrelated documents or repository quality gates.

Combined-source inventory digest: `d5b4d01153a4f1c3aae43afb9d7a12040fd96a5bc03722f9675435e98866bce8`.
Combined lockfile SHA-256: `b286df53ec756092943549207ed529145411066d5b0a141bbfb4037bb1457b56`.

The reconciled local `npm run verify` and formatting checks passed: 569 tests, 568 passed, one PostgreSQL-dependent test skipped, zero failures; 64 design-parity routes and all seven regression suites passed. The Python UX suite now contains 27 passing tests, including the four capture-pipeline tests already merged into main. The semantic-binding suite contains 29 passing tests. Local structural verification used the previously installed dependency archive; clean reconciliation and final CI installations are the authoritative checks for the updated lockfile. These figures supersede the pre-reconciliation local totals above, but do not replace the required final-revision GitHub and PostgreSQL results.

## Pending-email ownership recovery review correction

Review finding `discussion_r4821621929` was reproduced against `331583205be1abc21dd852b67fcbb4f8803c2f46`: an anonymous first registration could reserve an unverified email with a password unknown to the mailbox owner. Six of the newly added regression scenarios failed before the correction because recovery did not deliver a code for that pending account.

The existing forgot-password/reset-password service now supports **only** unverified, email-only, public client signups within a trusted client context that permits registration. Invited, privileged, linked-contact, disabled and non-public pending accounts remain ineligible. Eligibility is checked both when issuing and when redeeming the recovery code. A login lockout does not prevent ownership-based recovery, but requesting a code does not unlock or otherwise change the account.

A password is replaced only after the existing tenant-, interaction-, purpose- and credential-epoch-bound OTP is verified. Recovery increments the credential epoch and invalidates outstanding codes. It does not activate the pending account, mark a contact verified, provision a CRM record or authenticate the recovery flow. The owner must use the new password and complete the normal registration OTP on subsequent login. Neutral responses and admission limits remain in place; no public endpoint or runtime mounting is introduced by this repair.

Added `tests/backend/identity-auth/pending-email-recovery.test.ts`: eight top-level tests and ten negative-policy subtests. The identity suite now has **50 passing tests**, zero failures and zero skips in the local source-bound dependency environment. Coverage includes recovery after email reservation, no mutation before proof, stale registration-code invalidation, wrong/replayed/expired codes, cross-interaction and cross-tenant rejection, lockout recovery, privileged/invited/linked-account exclusion, registration-policy revalidation and the subsequent normal login. These component tests do not establish live message receipt or production identity activation. Final revised-head CI remains mandatory before merging.
