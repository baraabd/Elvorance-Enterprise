import { AppError } from '@elvorance/service-kit';
import type { AuthOtpChannel } from '@elvorance/contracts';
export interface ContactIdentity {
  channel: AuthOtpChannel;
  destination: string;
}
export function contactIdentity(channel: unknown, destination: unknown): ContactIdentity {
  if (typeof destination !== 'string' || destination.length > 254)
    throw new AppError(400, 'VALIDATION_ERROR', 'A valid contact is required.');
  if (channel === 'email') {
    const value = destination.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value) || /[\r\n\0]/u.test(value))
      throw new AppError(400, 'VALIDATION_ERROR', 'A valid email is required.');
    return { channel, destination: value };
  }
  if (channel === 'whatsapp' && /^\+[1-9][0-9]{6,14}$/u.test(destination))
    return { channel, destination };
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Use an international phone number or a valid email.',
  );
}
export function maskDestination(identity: ContactIdentity): string {
  if (identity.channel === 'whatsapp') return `+••••••${identity.destination.slice(-4)}`;
  const [local = '', host = ''] = identity.destination.split('@');
  const separator = host.lastIndexOf('.');
  return `${local.slice(0, 1)}•••@${host.slice(0, 1)}•••${host.slice(separator)}`;
}
