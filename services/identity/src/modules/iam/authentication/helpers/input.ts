import { AppError } from '@elvorance/service-kit';
import { contactIdentity, type ContactIdentity } from './contact-identity.ts';
export function inputObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new AppError(400, 'VALIDATION_ERROR', 'The authentication request is invalid.');
  return value as Record<string, unknown>;
}
export function inputContact(body: Record<string, unknown>): ContactIdentity {
  if (body.channel === 'email' && body.phoneNumber === undefined)
    return contactIdentity('email', body.email);
  if (body.channel === 'whatsapp' && body.email === undefined)
    return contactIdentity('whatsapp', body.phoneNumber);
  throw new AppError(400, 'VALIDATION_ERROR', 'Use exactly one authentication method.');
}
export function displayName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length < 2 ||
    value.trim().length > 150 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'A display name of 2 to 150 characters is required.',
    );
  return value.trim();
}
