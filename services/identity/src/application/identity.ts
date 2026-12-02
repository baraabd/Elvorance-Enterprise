import { roles } from '@elvorance/contracts';
import {
  array,
  assert,
  integer,
  object,
  oneOf,
  requireRole,
  text,
  type Transaction,
} from '@elvorance/service-kit';
import type { Principal } from '@elvorance/contracts';
import type { Membership, TenantProfile } from '../domain/model.ts';
export async function createTenant(
  tx: Transaction,
  principal: Principal,
  input: unknown,
): Promise<TenantProfile> {
  requireRole(principal, 'admin');
  const body = object(input);
  return tx.insert<TenantProfile>('tenant_profiles', {
    id: principal.tenantId,
    name: text(body.name, 'name', 2, 150),
    locale: text(body.locale ?? 'ar', 'locale', 2, 10),
    currency: text(body.currency ?? 'SAR', 'currency', 3, 3),
  });
}
/** Tenant display metadata only. OIDC account, roles and security settings are not managed here. */
export async function updateTenant(
  tx: Transaction,
  principal: Principal,
  input: unknown,
): Promise<TenantProfile> {
  requireRole(principal, 'admin');
  const body = object(input);
  const fields = new Set(['expectedVersion', 'name', 'locale', 'currency']);
  assert(
    Object.keys(body).every((key) => fields.has(key)) &&
      ['name', 'locale', 'currency'].some((key) => Object.hasOwn(body, key)),
    'TENANT_FIELDS',
    'Only tenant display metadata may be edited',
  );
  const expectedVersion = integer(body.expectedVersion, 'expectedVersion', 1);
  const current = await tx.get<TenantProfile>('tenant_profiles', principal.tenantId);
  assert(current, 'NOT_FOUND', 'Tenant display profile is not configured', 404);
  return tx.replace<TenantProfile>(
    'tenant_profiles',
    {
      ...current,
      name: text(body.name ?? current.name, 'name', 2, 150),
      locale: text(body.locale ?? current.locale, 'locale', 2, 10),
      currency: text(body.currency ?? current.currency, 'currency', 3, 3),
    },
    expectedVersion,
  );
}

export async function createMembership(
  tx: Transaction,
  principal: Principal,
  input: unknown,
): Promise<Membership> {
  requireRole(principal, 'admin');
  const body = object(input);
  return tx.insert<Membership>('memberships', {
    subject: text(body.subject, 'subject', 1, 150),
    displayName: text(body.displayName, 'displayName', 2, 150),
    roles: array(body.roles, 'roles', 6, 1).map((role) => oneOf(role, roles, 'role')),
    status: 'active',
  });
}
