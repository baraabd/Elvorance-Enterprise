# Staging load, final-delivery and protected Vercel repair

## Scope and source

Implementation is stacked on PR26 at `863cce8730fb6330a0db8736f5368092bbdd4f53`, preserving PR25's backup work and PR26's Admin work. Main at inspection was `63a266cfcc8c968a65e8b61237494f71ef8ad4a7`. This document records pre-publication execution, not advance approval of the eventual published SHA. No production/store release, independent human approval or physical-device acceptance is supplied.

## Observed hosted failure, not a new successful run

Railway staging-ops deployment `83e70cb6-4c5a-4bc8-a099-10df862c6834` passed readiness, 40 HTTP journey observations and 25 authorization/business-policy checks before failing its old single-principal load probe. It reported 312 requests, 16 failures and 19.843 seconds. Old probing masked several non-200 statuses as zero, so a specific HTTP 429 cause must not be asserted from that report alone. The code's single-principal workload was inconsistent with the existing principal budget. Existing server rate limits are unchanged by this repair.

The retained backup deployment `fbb5f15f-11f3-43e0-b0a2-554c97afc34d`, source `5d5a4807ecb7516a4e4b3b8efa77a08177108adb`, reported encrypted upload/readback and isolated restores of seven domain databases plus Keycloak on 29 November. This is not coordinated broker/database point-in-time recovery, off-site restoration or an approved recovery SLO.

## Changes

- Fail before network activity for infeasible single-principal load configuration. Schedule three distinct synthetic authenticated principals under both global and principal budgets, preserving server authorization and rate limits. Report HTTP status and error classifications separately; 429 and authentication failures cannot pass. Observe genuine refresh transitions.
- The new read-only soak is explicitly **seven minutes**, not the former five-minute profile. It retains minimum 3,000 requests and five minutes, and additionally requires the entire declared seven minutes. The original five-minute throughput/capacity target remains **NOT ESTABLISHED**; `capacityAcceptance` is false. This bounded soak is not a stress test, production capacity claim or approved business SLO.
- Extend the existing hosted API journey through milestone transitions, deliverable submission, separate client changes-requested, revision history, final client approval, staff completion and cross-role persisted rereads. Verify premature completion, wrong role/owner/tenant, stale version/revision and idempotent retry.
- Reconcile synthetic invoice ledger receipts after the existing negative-policy checks. No payment provider, real charge or actual customer product is represented.
- Build the real server-only Admin/Client/Representative entries for protected Vercel previews. Bind exact Git source, role, project/team origin, callback and asset hashes; reject production or wildcard origins and demo dependencies. Preserve shared styles and callback routing. No credentials enter static output.
- Add narrowly scoped, explicitly authorized additive Keycloak preview-origin reconciliation, with security-policy preconditions, before/after URL journal and verification that all other client settings remain unchanged. Preserve Railway callbacks. Gateway CORS must separately include the same exact origins.
- Correct semantic route comparison for equivalent identifier labels in nested registered paths, while preserving method/literal-segment/arity checks. Red-before/green-after and wrong-method/path tests demonstrate the change. Reviewed per-call bindings preserve missing-test debt; they are not executed business coverage or independent review.

## Pre-publication evidence

Pinned runtime: Node 24.22.1, npm 11.19.0, fresh locked `npm ci --include=dev`.

| Check                                  | Observed result                                                                                                                                                                                |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recursive Node suite after repairs     | 488 cases: 487 pass, zero failures, one local PostgreSQL skip                                                                                                                                  |
| Semantic-binding suite                 | 29 pass, zero failures/skips; overlaps recursive suite                                                                                                                                         |
| New load budget tests                  | 4 pass; original single-principal regression failed before repair                                                                                                                              |
| Preview-origin tests                   | 4 pass; overlaps recursive suite                                                                                                                                                               |
| Vercel public configuration tests      | 4 pass; overlaps recursive suite                                                                                                                                                               |
| New final-delivery integration         | 1 pass; actual loopback HTTP handlers, synthetic signed identities and memory repositories with deterministic inbox/outbox drains; NOT hosted OIDC, PostgreSQL, RabbitMQ or browser acceptance |
| TypeScript / architecture / formatting | Passed; zero architecture violations                                                                                                                                                           |
| Three role-specific static builds      | Executed locally with synthetic preview origins; not actual deployments                                                                                                                        |

A local Python browser installation could not resolve the repository-pinned greenlet 3.5.1 from the available package index. No requirement was downgraded and no browser result is inferred. Native devices and signing were not available in this execution. Published FULL-CI, hosted acceptance and browser results must be recorded from actual subsequent runs, not inferred from this table.

## Deployment and rollback boundaries

1. Review the exact published source and complete its unchanged FULL-CI. Do not merge temporary source-publication workflows or payloads.
2. Create protected Preview deployments only. Use `node tooling/scripts/hosted/build-vercel.mts`, Node24 and the appropriate `ELVORANCE_WEB_ROLE`; the Build Output API output is `.vercel/output`, with no conflicting output-directory override. Do not expose production credentials or deploy the default demo build.
3. Record the three deployment URLs. Add only those exact HTTPS origins to the gateway's existing CORS list, preserving existing web/native entries. Set staging-ops `STAGING_VERCEL_ORIGINS` to a role-to-origin-array JSON map; enable `STAGING_ALLOW_PREVIEW_ORIGIN_UPDATE=true` only for the reviewed first reconciliation. The operation must refuse unrelated Keycloak drift. Disable that update flag after successful readback.
4. Pin reviewed staging source/image identities. Run the existing acceptance operation, preserving original readiness, OIDC, policy, load, recovery and account-cleanup gates. Synthetic fixtures remain isolated by tenant. Do not erase failed attempts or mark a running one-shot job as accepted.
5. Rollback of the new ops test code means restoring the previously recorded source/image and public configuration. No new database migration is introduced here. Do not restore production data, delete business records or rewrite historical migrations as a rollback.
6. Preview-origin rollback removes only entries recorded as newly added in the URL journal, with exact-current-state readback and preserved pre-existing entries. Keep Vercel protection enabled; remove the new preview from use rather than bypass authentication. Roll back each frontend to its recorded previous deployment/source. A new Vercel project has no prior production deployment to promote.

## Remaining release gates

Full hosted/browser journeys for every release-scope screen, Admin identity-account/permission administration and durable/queryable audit completeness, original capacity targets and coordinated recovery, signed physical Android/iPhone acceptance, current main protection, qualified independent review, approved release manifest and production rollback drill remain distinct. A green build or synthetic final-delivery example cannot close those gates. Production decision remains NO-GO until the required evidence exists.
