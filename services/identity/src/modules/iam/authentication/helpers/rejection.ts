import { AppError } from '@elvorance/service-kit';
/** Plain transaction outcomes survive structured cloning. Throw only after commit. */
export interface AuthenticationRejection {
  rejection: { statusCode: number; code: string; message: string };
}
export function rejectAuthentication(error: AppError): AuthenticationRejection {
  return { rejection: { statusCode: error.statusCode, code: error.code, message: error.message } };
}
export function unwrapAuthentication<T>(value: T | AuthenticationRejection): T {
  if (typeof value === 'object' && value !== null && 'rejection' in value) {
    const { statusCode, code, message } = value.rejection;
    throw new AppError(statusCode, code, message);
  }
  return value;
}
