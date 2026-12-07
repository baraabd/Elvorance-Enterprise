# Private PDF handover — Staging acceptance and rollback

**Date:** 2026-12-02  
**Decision:** NOT PRODUCTION-APPROVED  
**Review:** PR #32, based on the unmerged PR #31 chain

## Delivered implementation

- Admin uploads a bounded PDF to a private S3-compatible store.
- Delivery verifies tenant, role, owner, revision and project version.
- Client downloads an authenticated PDF with SHA-256 integrity checks.
- Client expressly approves or requests revisions; old file revisions
  remain in the project history.
- The API gateway forwards only the exact binary download route,
  verifies PDF type, size, checksum and attachment disposition, and
  limits the larger upload body to its dedicated POST route.
- File downloads release the tenant database transaction before
  accessing object storage; reads have a bounded abort deadline.

## Required hosted acceptance before release

1. Apply the reviewed Staging-only Railway bucket/reference patch
   after explicit infrastructure approval. Never reuse the backup bucket.
2. Pin Gateway, Delivery, Admin and Client to the same reviewed SHA.
3. Prove real OIDC login and callback on the protected deployed URLs.
4. Upload a genuine private test PDF via Admin. Confirm its bytes and
   SHA-256 after downloading it as the owning customer.
5. Reject another tenant, wrong client, representative write access,
   mismatched checksum, oversized data, stale revisions and duplicate
   intent keys. Confirm no public bucket or presigned file URL exists.
6. Request a revision, upload the replacement, approve it as the client,
   and verify all three roles observe the final completed project.
7. Perform a same-environment rollback drill preserving stored files,
   object metadata, database migrations and older frontend aliases.

## Security and operations limits

- The isolated and CI tests are not hosted authenticated E2E proof.
- PDF signature/length checks are not malware scanning.
- The upload still awaits object storage during a database transaction;
  measure contention and bound retries before production capacity GO.
- S3 bucket privacy, encryption, durability and key rotation require
  live infrastructure evidence. No signing secret belongs in this file.
- No physical Android/iPhone acceptance, Keycloak role provisioning,
  searchable immutable audit, cross-region DR, approved RPO/RTO,
  branch-protection evidence or independent human GO is supplied here.

**Fail closed:** do not merge or deploy to Production until every
required gate has a verified artifact and independent approval.
