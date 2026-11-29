import { retainedBackup } from './retained-backup.mts';
try {
  console.log('ELVORANCE_RETAINED_BACKUP ' + JSON.stringify(await retainedBackup()));
} catch (error) {
  const message =
    error instanceof Error && /^BACKUP_[A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'BACKUP_OPERATION_FAILED_REDACTED';
  const code =
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[A-Z0-9]{5}$/.test(error.code)
      ? error.code
      : null;
  console.error('ELVORANCE_BACKUP_FAILURE ' + JSON.stringify({ passed: false, message, code }));
  process.exitCode = 1;
}
