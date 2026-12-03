import { describe, expect, it } from "vitest";
import {
  consultationDayWindow,
  withinConsultationHours,
} from "@research-management/shared/src/consultation-hours";

describe("Philippine consultation hours", () => {
  it.each([
    [60, "15:00"],
    [45, "15:15"],
    [30, "15:30"],
  ])("ends a %s-minute session by 4 PM", (duration, latest) => {
    const window = consultationDayWindow("2098-12-03", duration as number);
    expect(window.start.toISOString()).toBe("2098-12-03T00:00:00.000Z");
    expect(window.end.toISOString()).toBe("2098-12-03T08:00:00.000Z");
    expect(window.latestStart.toISOString()).toBe(
      new Date(`2098-12-03T${latest}:00+08:00`).toISOString(),
    );
  });
  it.each([
    ["08:00", "09:00", true],
    ["15:00", "16:00", true],
    ["07:59", "09:00", false],
    ["15:30", "16:30", false],
    ["16:00", "17:00", false],
  ])("validates the complete session %s–%s", (start, end, valid) => {
    expect(
      withinConsultationHours(
        new Date(`2098-12-03T${start}:00+08:00`),
        new Date(`2098-12-03T${end}:00+08:00`),
      ),
    ).toBe(valid);
  });
});
