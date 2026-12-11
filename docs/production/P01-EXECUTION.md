# P01 — release baseline and acceptance evidence

## Baseline

Source inspected: `bc4712b0925f639541ab77e4d0abbef302919418`.
This branch is work in progress, not sprint acceptance or production approval.
Existing OIDC, service ownership, database isolation and quality budgets remain unchanged.

## Required release journeys

| ID | Owner | Journey | Required evidence |
| --- | --- | --- | --- |
| P02-ACCOUNT | Identity | Invite/register, verify, provision, login, reset, revoke | Provider and CRM integration, browser/native and negative authorization tests |
| P03-ADMIN | Admin | Configure tenant, staff permissions, assignments, catalog, reports, audit | Persisted cross-role tests and independent review |
| P04-CLIENT | Client | Catalog, questionnaire, service request, profile, commercial/project/invoice details | Live UI-to-service tests, refresh persistence and ownership denials |
| P05-REP | Representative | Assignment, visit, quote, network/session/location lifecycle | Cross-role integration and physical-device acceptance |
| P06-COMMERCIAL | Sales/Billing | Quote decisions, contract consent, fulfillment, invoices and recorded settlement | Exact financial invariants, duplicate/concurrency and partial failure tests |
| P07-DELIVERY | Delivery | Submit, download/review, revise and approve deliverables, complete project | Text and file journeys, authorization, stale-version and storage failure tests |
| P08-COMMS | Communications | Conversation, read state, ticket replies and notifications | Cross-role persisted tests and tenant isolation |
| P09-QUALITY | Quality/Security | Same-source security, accessibility, load and recovery | Actual reports, not a manually filled PASS checklist |
| P10-RELEASE | Release owner | Signed candidates, isolated production plan and rollback | Independent approval, device evidence and explicit production authorization |

## P01 completion gates

- Exact source identity and a manifest for every deployed application/service.
- Fresh health/readiness and migrations evidence from the intended isolated environment.
- Feature acceptance matrix separating preview/demo from server entry points.
- Two-tenant fixtures and least-privilege test identities; no customer credentials in evidence.
- Actual main protection and required checks verified by readback, not merely described.
- Full CI on the final commit, without loosening tests or quality baselines.

Do not create a completed-sprint PR or merge this branch while these gates are open.
The branch may be used for normal read-only CI during implementation.

## Scope decisions

Preserve the current external OIDC fallback until the new identity path passes its gates.
Preserve recorded-payment semantics; no real charge or refund is authorized by implementation tests.
Keep foreground-only location and online-only behavior explicit unless a separately tested feature replaces them.
Text-only and file-bearing deliverables both require an accessible review path; file revisions must not require fabricated text edits.
Production deployment, real OTP recipient delivery and signed-device acceptance cannot be inferred from local component tests.
