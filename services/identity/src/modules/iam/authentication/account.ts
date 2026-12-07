import type { Entity, Role } from '@elvorance/contracts';
import { AppError } from '@elvorance/service-kit';
import type { OtpPurpose } from './types.ts';
export interface AuthAccount extends Entity {
  displayName: string;
  status: 'pending' | 'active' | 'disabled';
  email: string | null;
  emailVerifiedAt: number | null;
  phoneNumber: string | null;
  phoneVerifiedAt: number | null;
  passwordHash: string | null;
  roles: Role[];
  clientId: string | null;
  repId: string | null;
  sessionVersion: number;
  failedLoginAttempts: number;
  lockedUntil: number | null;
  initialEmailInvitation: boolean;
  publicSignup: boolean;
}
export interface RegistrationDraft {
  displayName: string;
  passwordHash: string | null;
  clientId: string;
}
export interface AuthenticationIntent extends Entity {
  purpose: OtpPurpose;
  binding: string;
  accountId: string | null;
  accountVersion: number | null;
  registration: RegistrationDraft | null;
  eligible: boolean;
}
export interface AuthenticationFlow extends Entity {
  binding: string;
  expiresAt: number;
  status: 'pending' | 'authenticated';
  accountId: string | null;
  sessionVersion: number | null;
  methods: string[];
  authenticatedAt: number | null;
}
/** Constructed by the OIDC interaction controller, never from request JSON or tenant headers. */
export interface AuthenticationContext {
  tenantId: string;
  clientId: string;
  allowedRoles: readonly Role[];
  allowRegistration: boolean;
  binding: string;
  expiresAt: number;
  address: string;
  requestId: string;
}
export function accountSubject(tenantId: string, id: string): string {
  return `${tenantId}:${id}`;
}
export function parseAccountSubject(subject: string): { tenantId: string; id: string } {
  const match = /^([\w-]{1,100}):([a-f0-9-]{36})$/u.exec(subject);
  const tenantId = match?.[1];
  const id = match?.[2];
  if (!tenantId || !id) throw new AppError(401, 'INVALID_TOKEN', 'The account subject is invalid.');
  return { tenantId, id };
}
export function sessionAssurance(version: number): string {
  return `urn:elvorance:session-version:${version}`;
}
export function matchesAssurance(account: AuthAccount, assurance: unknown): boolean {
  return account.status === 'active' && assurance === sessionAssurance(account.sessionVersion);
}
