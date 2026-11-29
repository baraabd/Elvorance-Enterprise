# Admin preproduction increment — 29 November 2026

This increment is stacked on the reviewed operational candidate, not an assertion that all Admin gaps are closed. Main application basis: `63a266cfcc8c968a65e8b61237494f71ef8ad4a7`. The original delegated source was transferred as a hash-verified public-source patch; it was independently inspected and tested by the executing assistant. This is not an independent human approval.

## Implemented

- Add the real service-request list/detail/review routes; creation/cancellation remain client-owned operations. Accepted requests expose the actual returned opportunity reference.
- Connect region, project-title and open-milestone metadata edits to existing versioned PATCH contracts. No financial or lifecycle fields are rewritten.
- Replace supported related identifiers with tenant-authorized bounded lists (customers, active regions, approved contracts, started visits, project milestones). Unresolved representative identity and route-plan assignment contracts are not invented.
- Preserve loading/error/retry, explicit confirmation, idempotency, stale-version and backend authorization guards.
- Fix a reproduced asynchronous-navigation defect: a late lookup failure must not replace a newer route. The regression failed before the generation check and passes afterward.

## Verification boundaries

Local main-based increment: types, boundaries and builds passed; Node suite **463 total, 462 passed, zero failed, one real-PostgreSQL test skipped**. This includes memory-backed real HTTP handlers and six additional tests relative to main, not hosted or physical-device acceptance. The integrated operational-plus-Admin candidate must run its own exact-source CI; these counts do not predeclare that result.

The local Admin E2E command refused memory storage in the managed CI-marked execution environment. Its guard was preserved, not bypassed. Mandatory CI must supply PostgreSQL and actual Chromium. The all-lists scenario waits for the existing gateway request-budget window rather than raising the production limit or silently retrying failed writes. All prior assertions remain.

Inventory and QA matrix are regenerated against the actual candidate, without a debt-baseline reset. The only modified semantic decisions bind the reviewed UI sources and newly connected service-request API. Static source bindings do not prove feature completeness.

## Still not accepted as complete

Effective identity account/role administration, queryable durable audit, full historical/export reporting, tenant/security settings, advanced catalog editing, contract amendment/termination, invoice adjustments/refunds, exhaustive original-screen parity and physical/mobile acceptance remain open. No payment collection, external push, route optimization or durable offline synchronization is implied. See the per-screen Sprint05 matrix for the remaining boundaries.
