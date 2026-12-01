# Elvorance preproduction release gate — 2026-12-01

## Scope and evidence status

This is a **fail-closed engineering release note**, not authorization to deploy to Production, not an independent review, and not a substitute for browser or physical-device acceptance. The versioned Admin tenant **display metadata** edit was implemented in a staged PR chain; it does not provision Keycloak accounts, edit roles, alter access claims or create a unified audit log.

### Newly confirmed security advisory and remediation

On the first PR31 required security lane, `npm audit` detected **critical** [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) affecting transitive `cross-spawn@7.0.6` via `@capacitor/cli -> @ionic/utils-subprocess`. The scan failed correctly; no security policy or mandatory gate was relaxed.

The reviewed fix pins the transitive `cross-spawn` dependency to **7.1.0** in the root `overrides` map and updates `package-lock.json` with its exact registry integrity. `npm ci`, `npm ls cross-spawn --all` and `npm audit --audit-level=high` in the isolated authoring environment showed the overridden 7.1.0 dependency and **zero reported vulnerabilities at that check**. Source build, types, boundaries, and all 508 executable local tests passed; the one local PostgreSQL duplicate prerequisite remained explicitly skipped. Fresh source-bound GitHub FULL-CI and its security lane must independently pass after this commit.

### Remaining release decisions (all unapproved)

- Full hosted **authenticated** Admin, Client and Representative UI journeys with real Keycloak accounts and cross-role persistence, including failure, offline and cross-tenant negatives, still need signed evidence. A smoke GET or a deterministic synthetic API example cannot close this.
- Real controlled file delivery and acceptance remains distinct from the existing synthetic staging fixture `url:null`, and no payment-provider charge is claimed.
- Admin effective account/role administration and queryable durable audit log remain feature gaps; modifying tenant display metadata cannot grant OIDC privileges.
- Branch protection for `main`, enforced up-to-date required CI, independent review, accepted PR integration and an immutable all-component manifest are not yet proven.
- Signed Android/iPhone builds tested on **physical devices**, with permissions and lifecycle evidence, remain unverified.
- Business-approved capacity SLO, retained backup schedule/escrow, PITR/cross-region DR, coordinated PostgreSQL/RabbitMQ recovery and production rollback drill remain unapproved.
- Production release decision is **NO-GO** until all gates in [issue #30](https://github.com/baraabd/Elvorance-Enterprise/issues/30) are independently evidenced and signed off.

No Production deployments, merges or human approvals are asserted by this note.
