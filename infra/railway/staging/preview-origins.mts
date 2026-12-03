import type { AdminClient } from '../../identity/admin-client.mts';
import type { IdentityDefinition } from '../../identity/types.mts';
import { ensure } from './target.mts';
export type PreviewOrigins = Partial<Record<'admin' | 'client' | 'rep', string[]>>;
export function parsePreviewOrigins(raw: string | undefined): PreviewOrigins {
  if (!raw) return {};
  ensure(raw.length <= 8000, 'Preview origin configuration is too large.');
  const value: unknown = JSON.parse(raw);
  ensure(
    value && typeof value === 'object' && !Array.isArray(value),
    'Preview origins must be a role map.',
  );
  const result: PreviewOrigins = {};
  for (const [role, entries] of Object.entries(value)) {
    ensure(role === 'admin' || role === 'client' || role === 'rep', 'Unknown preview role.');
    ensure(
      Array.isArray(entries) &&
        entries.length > 0 &&
        entries.length <= 5 &&
        new Set(entries).size === entries.length,
      'Preview role needs one to five distinct origins.',
    );
    for (const origin of entries) {
      ensure(
        typeof origin === 'string' &&
          new RegExp(
            '^https://' +
              (role === 'rep' ? 'elvorance-staging(?:-rep)?' : 'elvorance-staging-' + role) +
              '-[a-z0-9]+-baraa-abdullatifs-projects\\.vercel\\.app$',
          ).test(origin),
        'Only exact approved project/team preview origins are allowed.',
      );
    }
    result[role] = entries as string[];
  }
  return result;
}
export function augmentPreviewOrigins(
  definition: IdentityDefinition,
  origins: PreviewOrigins,
): IdentityDefinition {
  ensure(
    definition.publicConfig.environment === 'staging' &&
      definition.realm.realm === 'elvorance-staging',
    'Preview origins cannot modify production identity.',
  );
  return {
    ...definition,
    realm: {
      ...definition.realm,
      clients: definition.realm.clients.map((client) => {
        const role = (['admin', 'client', 'rep'] as const).find(
          (candidate) => client.clientId === `elvorance-${candidate}-web-staging`,
        );
        const extra = role ? (origins[role] ?? []) : [];
        return {
          ...client,
          redirectUris: [
            ...new Set([...client.redirectUris, ...extra.map((origin) => origin + '/callback')]),
          ],
          webOrigins: [...new Set([...client.webOrigins, ...extra])],
        };
      }),
    },
  };
}
function record(value: unknown): Record<string, unknown> {
  ensure(
    value && typeof value === 'object' && !Array.isArray(value),
    'Invalid identity client representation.',
  );
  return value as Record<string, unknown>;
}
function strings(value: unknown): string[] {
  ensure(
    Array.isArray(value) && value.every((item) => typeof item === 'string'),
    'Invalid identity origin collection.',
  );
  return value as string[];
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + stable(item))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
function protectedFields(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !['redirectUris', 'webOrigins'].includes(key)),
  );
}
/** Additive exact-origin update only. All other client/role/PKCE settings must remain unchanged. */
export async function reconcilePreviewOrigins(
  admin: AdminClient,
  definition: IdentityDefinition,
  origins: PreviewOrigins,
  allowUpdate: boolean,
) {
  const journal: Array<{
    clientId: string;
    changed: boolean;
    before: { redirectUris: string[]; webOrigins: string[] };
    after: { redirectUris: string[]; webOrigins: string[] };
  }> = [];
  for (const role of Object.keys(origins)) {
    const clientId = `elvorance-${role}-web-staging`;
    const desired = definition.realm.clients.find((client) => client.clientId === clientId);
    ensure(desired, 'Missing approved web identity client.');
    const matches = await admin.get(
      '/admin/realms/elvorance-staging/clients?clientId=' + encodeURIComponent(clientId),
    );
    ensure(
      Array.isArray(matches) && matches.length === 1,
      'Expected exactly one existing staging web client.',
    );
    const match = record(matches[0]);
    ensure(
      typeof match.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(match.id),
      'Invalid identity client identifier.',
    );
    const path = '/admin/realms/elvorance-staging/clients/' + match.id;
    const before = record(await admin.get(path));
    ensure(
      before.clientId === clientId &&
        before.publicClient === true &&
        before.enabled === true &&
        before.standardFlowEnabled === true &&
        before.implicitFlowEnabled === false &&
        before.directAccessGrantsEnabled === false &&
        before.serviceAccountsEnabled === false &&
        before.fullScopeAllowed === false &&
        before.bearerOnly === false &&
        record(before.attributes)['pkce.code.challenge.method'] === 'S256',
      'Existing client security differs from the reviewed policy; refusing origin update.',
    );
    const old = {
      redirectUris: strings(before.redirectUris),
      webOrigins: strings(before.webOrigins),
    };
    const next = { redirectUris: desired.redirectUris, webOrigins: desired.webOrigins };
    ensure(
      old.redirectUris.every((uri) => next.redirectUris.includes(uri)) &&
        old.webOrigins.every((origin) => next.webOrigins.includes(origin)),
      'Origin update must preserve every existing entry; reconcile unapproved drift first.',
    );
    const changed =
      stable([...old.redirectUris].sort()) !== stable([...next.redirectUris].sort()) ||
      stable([...old.webOrigins].sort()) !== stable([...next.webOrigins].sort());
    if (changed) {
      ensure(allowUpdate, 'Preview origins need an explicitly authorized additive update.');
      await admin.write('PUT', path, next);
    }
    const after = record(await admin.get(path));
    ensure(
      stable(protectedFields(before)) === stable(protectedFields(after)),
      'Unrelated identity settings changed; manual review required.',
    );
    ensure(
      stable(strings(after.redirectUris).sort()) === stable([...next.redirectUris].sort()) &&
        stable(strings(after.webOrigins).sort()) === stable([...next.webOrigins].sort()),
      'Identity preview origin readback mismatch.',
    );
    journal.push({ clientId, changed, before: old, after: next });
  }
  return {
    scope: 'Exact protected staging preview origins only; no role or credential changes',
    journal,
    passed: true,
  };
}
