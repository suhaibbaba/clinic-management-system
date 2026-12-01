import { type TimelineEntry, type TimelineEntryType } from "@clinic/shared";

export interface TimelineRow extends Record<string, unknown> {
  readonly id: string;
  readonly type: TimelineEntryType;
  readonly occurred_at: Date;
  readonly title: string;
  readonly detail: Record<string, unknown>;
}

export function toTimelineEntry(row: TimelineRow): TimelineEntry {
  return {
    id: row.id,
    type: row.type,
    occurredAt: new Date(row.occurred_at).toISOString(),
    title: row.title,
    detail: row.detail,
  };
}
