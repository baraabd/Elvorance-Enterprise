# P07 verification record — 11 December 2026

## Source and scope

Baseline: `bc4712b0925f639541ab77e4d0abbef302919418`.
Verified source digest: `cb25c005a4f7cb1776fba0f7230687ecbd42e287d02aecc268b1f154a9990ad6`.
Scope: text-only delivery review and requested PDF-only revisions, not P07 closure.

## Executed evidence

The isolated GitHub Actions run `48865934782`, job `150269107546`, applied
checksum-verified source, regenerated inventories and executed the existing checks
with disposable PostgreSQL 16.16. Its artifact is `p07-materialization-verification`
(artifact ID `16564178552`). This is pre-candidate verification, not FULL-CI.

`npm run verify` passed types, boundaries, builds, tests, parity and regressions.
The main suite reported 601 passed, 0 failed and 0 skipped. Both new PostgreSQL
scenarios passed: text approval/completion and concurrent PDF revision/replay.
Existing isolation checks allowed seven service-owned database connections and
rejected all 42 cross-service connections.

`npm run check:format` and `npm run inventory:check` passed, with the source digest
above and unchanged debt thresholds. `npm run test:identity:auth` reported
50 passed, 0 failed and 0 skipped; this is not OTP activation proof.

The local focused delivery/admin/UI suite passed 23 tests without failure or skips.
The initial 22-test regression comparison produced 9 failures and 13 passes with
the original production code, then 22 passes with the repaired production code.

The first PostgreSQL run (`48864572976`) failed both new scenarios because an
older lifecycle scenario had mutated the shared test client's customer binding.
The fixture now captures an isolated identity matrix; an additional regression
proves independence from that mutation. Ownership and authorization checks remain
unchanged. No test was removed, skipped or weakened to obtain the successful run.

## Evidence limitations and release gates

These delivery scenarios use synthetic authentication and object storage; they do
not prove hosted Keycloak, a real private-storage provider, file scanning or devices.
The local Chromium suite was not executed: its existing CI guard correctly rejected
memory persistence in this environment. No guard was bypassed.

The clean candidate excludes the temporary transport files/workflow and preserves
the verified implementation and generated inventories. FULL-CI must run on that
candidate and be inspected separately, including mandatory browser/runtime/native
lanes. An independent review and the remaining P07 acceptance evidence are required.
No merge, production deployment, OTP activation or complete sprint acceptance is
recorded here. The other P01–P10 work and main-branch protection remain separate.
