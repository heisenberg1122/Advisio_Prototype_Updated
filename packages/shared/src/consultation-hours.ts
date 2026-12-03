export const CONSULTATION_HOURS_LABEL = "8:00 AM–4:00 PM (Philippine time)";

export function consultationDayWindow(date: string, durationMinutes: number) {
  const start = new Date(`${date}T08:00:00+08:00`);
  const end = new Date(`${date}T16:00:00+08:00`);
  return { start, end, latestStart: new Date(+end - durationMinutes * 60_000) };
}

export function withinConsultationHours(start: Date, end: Date) {
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start)
    return false;
  const date = new Date(+start + 8 * 3_600_000).toISOString().slice(0, 10);
  const window = consultationDayWindow(date, 0);
  return start >= window.start && end <= window.end;
}
