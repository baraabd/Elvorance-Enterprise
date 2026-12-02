import { randomUUID } from 'node:crypto';
import { createIdentityFixtures } from './identity-fixture.mts';
import { hostedJourney, hostedFinalDelivery, hostedLedgerSettlement } from './journey.mts';
import { policyChecks } from './policy-checks.mts';
import { sustainedLoad } from './load.mts';
import { recovery } from './recovery.mts';
import { identityAdmin, identityDefinition } from './bootstrap.mts';
import { parsePreviewOrigins, reconcilePreviewOrigins } from './preview-origins.mts';
import { assertStaging, ensure, sourceRevision } from './target.mts';
export async function runHostedAcceptance() {
  assertStaging();
  const startedAt = new Date().toISOString();
  const source = sourceRevision();
  const tenantId = 'stg-accept-' + randomUUID();
  const previewOrigins = parsePreviewOrigins(process.env.STAGING_VERCEL_ORIGINS);
  const previewIdentity = Object.keys(previewOrigins).length
    ? await reconcilePreviewOrigins(
        await identityAdmin(),
        identityDefinition(),
        previewOrigins,
        process.env.STAGING_ALLOW_PREVIEW_ORIGIN_UPDATE === 'true',
      )
    : { scope: 'No Vercel preview origins requested', passed: true };
  const identities = await createIdentityFixtures();
  const report: Record<string, unknown> = {
    schemaVersion: 1,
    scope: 'Hosted staging engineering acceptance with synthetic accounts',
    source,
    startedAt,
    tenantId,
    keycloak: identities.keycloak,
    previewIdentity,
    passed: false,
  };
  let success = false;
  try {
    const flow = await hostedJourney(identities, tenantId);
    report.journey = flow.report;
    report.finalDelivery = await hostedFinalDelivery(identities, flow, tenantId);
    report.policy = await policyChecks(identities, flow, tenantId);
    report.finalLedger = await hostedLedgerSettlement(flow);
    report.requests = flow.http.observations;
    const loadSessions = [];
    for (let index = 0; index < 3; index++) {
      const account = await identities.create({ tenantId, roles: ['admin'] });
      loadSessions.push(await identities.login(account, 'admin'));
    }
    const load = await sustainedLoad(loadSessions);
    report.load = load;
    ensure(load.passed, 'Proposed sustained-load engineering budget was not met.');
    report.recovery = await recovery(tenantId, flow.recoveryReplay);
    success = true;
  } finally {
    try {
      report.accountCleanup = await identities.cleanup();
    } catch {
      success = false;
      report.accountCleanup = {
        passed: false,
        message: 'Fixture cleanup incomplete; inspect restricted operator logs.',
      };
    }
    report.completedAt = new Date().toISOString();
    report.passed = success;
    report.releaseApproval = false;
    report.fixtureData =
      'Synthetic tenant business records retained for review, isolated by tenant; temporary accounts and restore databases removed.';
    console.log('ELVORANCE_ACCEPTANCE ' + JSON.stringify(report));
  }
  ensure(report.passed, 'Hosted acceptance or fixture cleanup failed.');
  return report;
}
