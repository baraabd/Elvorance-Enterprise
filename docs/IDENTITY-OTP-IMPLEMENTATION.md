# Identity OTP reference adaptation — implementation and acceptance status

## Release decision

**INACTIVE FOUNDATION / NOT APPROVED FOR ACTIVATION OR DEPLOYMENT.** This is an implementation slice, not a completed identity replacement. Integration of PR #33 is limited to this dormant code and is conditional on successful final-revision CI. The requested end-to-end feature has **not** been activated. Existing OIDC login, service startup, migrations and the three application entry points remain unchanged. No production data, provider secrets, branch protection, Railway or Vercel settings are changed by this PR.

The OTP service, account application service, delivery adapters and presentation components exist. The production HTTP/OIDC bridge, administrative API endpoints, application mounting, CRM provisioning handoff and release verification remain incomplete. Do not equate passing component tests with a production identity system.

## Pinned provenance and adaptation boundary

Reference: `baraabd/homeservicemarketplace`, `develop`, commit `cf6bb83dbeef80ae4d20328a66b18fd2b851bc1a`.
Target starting point: `baraabd/Elvorance-Enterprise`, `main`, commit `f732b013508d139b07806478f6fee96cf86a7865`.

Reviewed reference modules include:

- `apps/api/src/modules/iam/authentication/services/otp.service.ts`, `authentication.service.ts`, `password.service.ts`, and their tests.
- `apps/api/src/modules/iam/authentication/helpers/otp-codec.ts`.
- `apps/api/src/infrastructure/auth-channel/auth-channel.service.ts`, `otp-delivery.service.ts`, `whatsapp-auth.adapter.ts`, the Meta and GREEN-API transports and configuration validator.
- `apps/web/src/app/components/auth/` and `packages/contracts/src/iam/`.

The reference uses NestJS, Prisma and React. Elvorance uses independent Fastify services, its tenant-scoped repository and DOM presentation modules, with existing OIDC Authorization Code + PKCE and native secure storage. This change adapts modular responsibilities and tested behaviors; it is **not a byte-for-byte framework migration**, does not add NestJS/Prisma/React, and does not replace OIDC with an unreviewed parallel token issuer.

## Implemented code, not yet mounted in production

| Responsibility                                                                     | Location                                                                              | Boundary                                                                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Typed authentication and administrative presentation API ports                     | `packages/contracts/src/authentication.ts`                                            | No browser tokens or provider credentials                                     |
| OTP creation, hashing, verification, resend                                        | `services/identity/src/modules/iam/authentication/services/otp.service.ts`            | Transaction-owned; no session issuance                                        |
| Email/password login, WhatsApp login, registration, recovery, contact verification | `services/identity/src/modules/iam/authentication/services/authentication.service.ts` | Requires trusted server-created `AuthenticationContext`; no HTTP registration |
| Password hashing and persisted rate budgets                                        | Adjacent password/login-attempt services                                              | Real Argon2id and tenant-owned counters                                       |
| Account/challenge/contact/settings repositories                                    | `services/identity/src/infrastructure/persistence/`                                   | Uses the existing transaction abstraction                                     |
| Persisted channel selection with administrator contact prerequisite                | `infrastructure/auth-channel/auth-channel.service.ts`                                 | Active admin, matching tenant, own verified destination, optimistic version   |
| SMTP, Meta and GREEN-API transport adapters                                        | `infrastructure/auth-channel/`                                                        | Real transport implementation; test transports used in tests                  |
| Encrypted deferred delivery                                                        | `otp-dispatcher.ts`, `secret-box.ts`                                                  | AES-256-GCM, transaction enqueue, post-commit network I/O, bounded retries    |
| Login, registration, recovery and OTP pages                                        | `packages/ui/src/auth/`                                                               | Shared Elvorance RTL presentation; not mounted into app routes                |
| Administrator channel and contact-verification UI                                  | `authentication-settings.ts`                                                          | Two options, one selected channel; typed API port, no production endpoint     |
| Additive schema definition                                                         | `services/identity/src/infrastructure/migrations/004_authentication.ts`               | **Not registered in runtime migrations**                                      |

## Reference parity and intentional differences

| Behavior                                                                          | Status in this change                                                                                                                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Persisted `auth.otpChannel`, default WhatsApp, saved email choice wins            | Implemented and component-tested                                                                                                                              |
| One active channel for new sign-ins; no silent provider fallback                  | Implemented and tested                                                                                                                                        |
| Email password proof followed by OTP                                              | Implemented in application service and presentation tests                                                                                                     |
| WhatsApp passwordless login                                                       | Implemented and tested                                                                                                                                        |
| Signup remains pending until OTP verification                                     | Implemented; public signup only permits client role                                                                                                           |
| Signup passwords cannot be overwritten by duplicate anonymous registration        | Implemented and tested                                                                                                                                        |
| Six-digit OTP, five-minute validity, five failed attempts, three resends          | Implemented and tested                                                                                                                                        |
| Original channel/destination remain bound across resend and administrator changes | Implemented and tested                                                                                                                                        |
| Unknown/pending WhatsApp login challenge namespace must not reveal account status | Implemented and tested                                                                                                                                        |
| Administrator must verify own contact before channel switching                    | Implemented and tested, including active-account and tenant checks                                                                                            |
| Email recovery                                                                    | **Intentional difference:** OTP instead of the reference's legacy email reset link, following this task's request                                             |
| Password minimum                                                                  | Elvorance implementation currently uses 14–128 characters; final product policy/parity approval remains required                                              |
| Password reset revokes sessions                                                   | **Not complete:** it increments the credential epoch and invalidates local flows/challenges, but existing OIDC tokens are not revoked by this inactive module |
| Framework and persistence                                                         | Adapted to existing Elvorance boundaries, not identical NestJS/Prisma/React code                                                                              |
| Customer provisioning after signup                                                | A tenant-owned pending request is recorded; CRM handoff and acknowledgement are **not implemented**                                                           |
| Native/session/provider acceptance                                                | **Not executed end to end**                                                                                                                                   |

## Security properties covered by executable tests

OTP digests use the reference Argon2id profile (`m=19456,t=2,p=1`), a challenge-bound salt, a server pepper, and an Elvorance domain separator. OTPs and passwords are not stored in plaintext. Delivery needs recoverable OTP material temporarily, so the queue stores authenticated ciphertext, with tenant/job associated data, then clears it after successful acceptance, expiry or terminal failure. A provider acceptance is **not** proof of delivery to a person.

Wrong OTP/password attempts return **plain serializable rejection values** inside the transaction, then throw after commit. This preserves counter updates and error codes in both the structured-cloning test adapter and the PostgreSQL transaction abstraction. Replaying a consumed code, using the wrong purpose, binding or tenant, and concurrent duplicate consumption are rejected in the transactional test adapter.

The application service does not trust role, tenant or customer ID fields in registration JSON. Its `AuthenticationContext` is **a trusted internal capability, not a request DTO**. The future controller must derive it from a validated OIDC interaction and registered client. It must not be constructed by spreading an HTTP body, arbitrary tenant header, or user-controlled redirect.

Authentication audit records are saved locally in `auth_audit_log` within the owning transaction, without publishing unbound RabbitMQ events or sending account security details through the general notifications service. A pending CRM provisioning record is not a provisioned customer and must not be treated as one during activation.

Provider error bodies and exceptions are not persisted or displayed. GREEN-API uses an explicit HTTPS provider-origin allowlist and refuses redirects. Meta requires an approved authentication template configuration. SMTP refuses insecure production/local-mailbox overrides. Real credentials were not used.

## Original verification evidence and limitations

Executed locally with Node **24.22.1**, resolved dependencies from a clean GitHub Actions installation using npm **11.19.0**, and real native Argon2:

- `npm run check:types`: successful after final formatting.
- `npm run check:boundaries`: successful; zero violations.
- `npm run build`: successful in the full verification invocation.
- `npm run test:identity:auth`: **29 passing tests**: 22 backend/component tests and 7 DOM presentation tests.
- `npm test`: **519 passing, 1 skipped, 0 failing** (520 total after the new tests).
- `npm run check:format`: successful repository-wide.
- `npm run test:parity`: zero failed routes/assets and zero runtime errors on the existing applications.
- `npm run test:regression`: all seven existing frontend flow suites passed.

The combined `npm run verify` invocation exceeded the local execution window on a later rerun; its individual test step was rerun successfully. The final pull request's CI run is authoritative for the committed SHA. Do not describe a pending CI run as successful.

The local package-lock-only dependency pruning used the container's npm 10.9.2 with an engine warning; the committed lockfile must also pass the repository-pinned npm 11.19.0 clean installation in CI. No test was removed or disabled to obtain the above result.

**Not executed:** new-schema PostgreSQL/RLS integration across processes; actual SMTP delivery; actual Meta/GREEN-API delivery; browser E2E through a real OIDC issuer; native Android/iOS login/refresh/logout; signed builds; staging deployment; real accessibility scan or responsive visual regression. DOM tests are not screenshots, browser E2E, or proof of WCAG compliance.

## Mandatory completion gates before feature activation

1. Implement and independently review the OIDC interaction bridge while preserving Authorization Code + PKCE, existing issuer/client claims, secure native token storage, nonce/state, exact redirect validation, and server-side tenant/role selection. Do not activate a second issuer implicitly.
2. Add the public interaction controllers with signed interaction binding, CSRF/origin enforcement, narrow CORS, rate limits, secure cookie/proxy handling, safe responses and reviewed route contracts.
3. Implement authenticated administrator channel/contact endpoints and mount the new components into Admin, Client and Representative entry points without breaking the external OIDC rollback path.
4. Implement immediate session/refresh-token revocation and test password-reset/logout/replay races against the actual identity provider. Incrementing `sessionVersion` alone does not revoke existing Elvorance JWTs.
5. Implement the durable CRM signup handoff and acknowledgement; do not authorize a newly registered client against an unprovisioned customer record. Define invitation/provisioning for admin and representative accounts, rather than public privileged registration.
6. Register migration 004 only after PostgreSQL integration tests, backup/rollback review, uniqueness/RLS verification, and expired challenge/rate-limit/audit/delivery retention jobs. The current schema is deliberately inactive.
7. Complete delivery worker lifecycle, production dependency packaging for native Argon2 and SMTP, secret-manager configuration/rotation, monitoring and user-visible delivery failure handling. Do not log OTPs or provider credentials.
8. Test real email and WhatsApp delivery using authorized staging accounts, then real browser/native journeys, accessibility/responsiveness, all existing CI lanes, conflict status and an independent review of the final SHA.

These are **feature activation gates**, not completed tasks. A green PR may integrate the inactive foundation without enabling its schema, delivery worker or authentication routes. Integration must not be presented as completion of the requested identity system. Existing production authentication remains unchanged until the above gates pass. Final-SHA CI and merge status must be read from GitHub rather than inferred from this document.

## PR #33 CI repair scope

The original PR had a stale production inventory. Regenerating it correctly exposed 35 newly introduced non-null assertions rejected by the existing debt gate. They were replaced with explicit validation, stable closure snapshots or test assertions; the debt and quality baselines were not expanded. Three additional backend tests cover malformed subjects, missing encrypted delivery payloads and invalid transport configuration. The identity suite now contains 32 tests. The 28 new callback warnings received source-bound navigation, local-state, typed-port or lifecycle annotations, without inventing HTTP endpoints or clearing test debt.

The failing visual repeat was `rep-messages-390.png`: 14 pixels differed with a maximum RGB delta of 3, exceeding the unchanged limit of 1. Captures now wait for loaded fonts and require two consecutive pixel-identical screenshots, with a six-capture bound. An unstable capture fails and removes stale evidence. This stabilization never consults a baseline image, applies no masks and does not change `visual_compare.py` or its tolerances. Five new capture tests cover stabilization, one-level differences, dimension changes, corrupt images and invalid attempt limits.

The generated production inventories must be committed after reviewing the final source and must pass both normal drift detection and the unchanged quality/debt checks. These repairs do not implement any of the activation gaps above. See `IDENTITY-OTP-PR33-REPAIR.md` and the PR checks for revision-specific execution evidence.
