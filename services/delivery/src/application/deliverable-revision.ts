import { now } from '@elvorance/service-kit';
import type { Deliverable } from '../domain/model.ts';

/** Snapshot the reviewed revision before publishing its replacement, in the same transaction. */
export function nextDeliverableRevision(
  item: Deliverable,
  replacement: Pick<Deliverable, 'title' | 'content' | 'url' | 'file'>,
): Deliverable {
  return {
    ...item,
    ...replacement,
    status: 'pending',
    revision: item.revision + 1,
    submittedAt: now(),
    reviewedAt: null,
    feedback: '',
    history: [
      ...item.history,
      {
        content: item.content,
        url: item.url,
        revision: item.revision,
        feedback: item.feedback,
        file: item.file ?? null,
      },
    ],
  };
}
