import type { Entity } from '@elvorance/contracts';
import { escapeHtml, statusLabel } from './live-format.ts';

interface DeliveryFile {
  filename: string;
  sha256: string;
  revision: number;
  byteLength: number;
  contentType: 'application/pdf';
}
export interface LiveDeliverable {
  id: string;
  title: string;
  content: string;
  revision: number;
  status: 'pending' | 'approved' | 'changes_requested';
  url: string | null;
  feedback: string;
  file: unknown;
}
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Reject incomplete review data instead of treating malformed file metadata as text-only. */
export function readDeliverable(value: unknown): LiveDeliverable | null {
  const item = record(value);
  if (
    !item ||
    typeof item.id !== 'string' ||
    !item.id ||
    typeof item.title !== 'string' ||
    !item.title.trim() ||
    typeof item.content !== 'string' ||
    item.content.trim().length < 30 ||
    !positiveInteger(item.revision) ||
    !['pending', 'approved', 'changes_requested'].includes(String(item.status))
  )
    return null;
  return {
    id: item.id,
    title: item.title,
    content: item.content,
    revision: item.revision,
    status: item.status as LiveDeliverable['status'],
    url: typeof item.url === 'string' ? item.url : null,
    feedback: typeof item.feedback === 'string' ? item.feedback : '',
    file: item.file,
  };
}
export function deliverableFile(item: LiveDeliverable): DeliveryFile | null {
  const file = record(item.file);
  if (
    !file ||
    typeof file.filename !== 'string' ||
    !file.filename.trim() ||
    typeof file.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(file.sha256) ||
    file.contentType !== 'application/pdf' ||
    file.revision !== item.revision ||
    !positiveInteger(file.byteLength) ||
    file.byteLength > 512 * 1024
  )
    return null;
  return {
    filename: file.filename,
    sha256: file.sha256,
    revision: item.revision,
    byteLength: file.byteLength,
    contentType: 'application/pdf',
  };
}
export function canReviewDeliverable(project: Entity, item: LiveDeliverable): boolean {
  return (
    positiveInteger(project.version) &&
    ['planning', 'active'].includes(String(Reflect.get(project, 'status'))) &&
    item.status === 'pending' &&
    (item.file == null || deliverableFile(item) !== null)
  );
}
function safeLink(value: string | null): string {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    return (
      '<p><a target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="' +
      escapeHtml(url.href) +
      '">فتح رابط التسليم في نافذة جديدة</a></p>'
    );
  } catch {
    return '';
  }
}
export function deliveryControls(project: Entity, role: 'rep' | 'client' | 'admin'): string {
  const items: unknown = Reflect.get(project, 'deliverables');
  if (!Array.isArray(items)) return '';
  return items
    .map((value: unknown) => {
      const item = readDeliverable(value);
      if (!item)
        return '<p role="status">تفاصيل التسليم غير مكتملة. حدّث المشروع قبل المراجعة.</p>';
      const file = deliverableFile(item);
      const download = file
        ? '<button type="button" class="btn btn-secondary" data-live-file-project="' +
          escapeHtml(project.id) +
          '" data-live-file-deliverable="' +
          escapeHtml(item.id) +
          '">تنزيل PDF: ' +
          escapeHtml(file.filename) +
          '</button>'
        : item.file == null
          ? '<p class="small muted">تسليم نصي — لا يوجد ملف مرفق.</p>'
          : '<p role="status">بيانات الملف غير صالحة للمراجعة. حدّث المشروع قبل اتخاذ القرار.</p>';
      const form =
        role === 'client' && canReviewDeliverable(project, item)
          ? '<form class="stack" data-live-form="deliverable-review" data-project-id="' +
            escapeHtml(project.id) +
            '" data-deliverable-id="' +
            escapeHtml(item.id) +
            '">' +
            '<label>قرار المراجعة <select class="select" name="decision" required>' +
            '<option value="approved">الموافقة على التسليم</option>' +
            '<option value="changes_requested">طلب تعديل التسليم</option></select></label>' +
            '<label>الملاحظات <textarea name="feedback" rows="2" maxlength="3000"></textarea></label>' +
            '<label><input type="checkbox" name="consent" required> راجعت محتوى التسليم ومرفقاته إن وجدت وأؤكد قراري</label>' +
            '<button class="btn btn-primary" type="submit">حفظ قرار التسليم</button></form>'
          : '';
      return (
        '<section class="stack" aria-label="' +
        escapeHtml(item.title) +
        '">' +
        '<h3>' +
        escapeHtml(item.title) +
        '</h3><p>المراجعة ' +
        escapeHtml(item.revision) +
        ' — ' +
        escapeHtml(statusLabel(item.status)) +
        '</p>' +
        '<p style="white-space:pre-wrap;overflow-wrap:anywhere">' +
        escapeHtml(item.content) +
        '</p>' +
        safeLink(item.url) +
        (item.feedback ? '<p>ملاحظات المراجعة: ' + escapeHtml(item.feedback) + '</p>' : '') +
        download +
        form +
        '</section>'
      );
    })
    .join('');
}
