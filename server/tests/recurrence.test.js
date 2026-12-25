import { describe, it, expect } from "vitest";
import { isRecurrence, nextDueAt, normalizeRecurrence, offsetOfAllDay } from "../src/lib/recurrence.js";

const at = (y, m, d, h = 9) => Date.UTC(y, m - 1, d, h);

describe("recurrence", () => {
  it("normalizes unknown and none to null", () => {
    expect(normalizeRecurrence("none")).toBeNull();
    expect(normalizeRecurrence("hourly")).toBeNull();
    expect(normalizeRecurrence("weekly")).toBe("weekly");
  });

  it("steps daily, weekly, weekdays, monthly and yearly", () => {
    const now = at(2000, 1, 1);
    expect(nextDueAt(at(2099, 1, 10), "daily", now)).toBe(at(2099, 1, 11));
    expect(nextDueAt(at(2099, 1, 10), "weekly", now)).toBe(at(2099, 1, 17));
    expect(nextDueAt(at(2099, 1, 10), "monthly", now)).toBe(at(2099, 2, 10));
    expect(nextDueAt(at(2099, 1, 10), "yearly", now)).toBe(at(2100, 1, 10));
  });

  it("skips Saturday and Sunday for weekdays", () => {
    const now = at(2000, 1, 1);
    // 2099-01-09 is a Friday.
    expect(new Date(at(2099, 1, 9)).getUTCDay()).toBe(5);
    expect(nextDueAt(at(2099, 1, 9), "weekdays", now)).toBe(at(2099, 1, 12));
  });

  it("clamps the day to the end of a shorter month", () => {
    const now = at(2000, 1, 1);
    expect(nextDueAt(at(2026, 1, 31), "monthly", now)).toBe(at(2026, 2, 28));
    expect(nextDueAt(at(2028, 2, 29), "yearly", now)).toBe(at(2029, 2, 28));
  });

  it("lands on the next occurrence still in the future", () => {
    const now = at(2026, 1, 5, 12);
    expect(nextDueAt(at(2026, 1, 1), "daily", now)).toBe(at(2026, 1, 6));
  });

  it("knows every so many units, a month's nth weekday and counting from the day it was done", () => {
    for (const ok of ["none", "weekdays", "FREQ=WEEKLY;INTERVAL=2", "FREQ=MONTHLY;BYDAY=-1FR", "FREQ=MONTHLY;INTERVAL=3;BYDAY=1MO;FROM=DONE", "FREQ=DAILY;FROM=DONE"]) expect(isRecurrence(ok), ok).toBe(true);
    for (const bad of ["", "FREQ=WEEKLY;BYDAY=1MO", "FREQ=MONTHLY;BYDAY=5FR", "FREQ=DAILY;INTERVAL=0", "FREQ=HOURLY", "toString", null, 4]) expect(isRecurrence(bad), String(bad)).toBe(false);
    const now = at(2000, 1, 1);
    expect(nextDueAt(at(2099, 1, 10), "FREQ=WEEKLY;INTERVAL=2", now)).toBe(at(2099, 1, 24));
    expect(nextDueAt(at(2099, 1, 10), "FREQ=DAILY;INTERVAL=10", now)).toBe(at(2099, 1, 20));
    expect(nextDueAt(at(2099, 1, 10), "FREQ=YEARLY;INTERVAL=2", now)).toBe(at(2101, 1, 10));
  });

  it("finds a month's last or nth weekday, this month's too when it is still to come", () => {
    const now = at(2000, 1, 1);
    // January 2027 starts on a Friday: Fridays are 1, 8, 15, 22, 29.
    expect(nextDueAt(at(2027, 1, 29), "FREQ=MONTHLY;BYDAY=-1FR", now)).toBe(at(2027, 2, 26));
    expect(nextDueAt(at(2027, 1, 5), "FREQ=MONTHLY;BYDAY=-1FR", now)).toBe(at(2027, 1, 29));
    expect(nextDueAt(at(2027, 1, 8), "FREQ=MONTHLY;BYDAY=2FR", now)).toBe(at(2027, 2, 12));
    expect(nextDueAt(at(2027, 1, 31), "FREQ=MONTHLY;INTERVAL=3;BYDAY=1MO", now)).toBe(at(2027, 4, 5));
  });

  it("counts from the day it was done, at the time of day it was due", () => {
    const due = at(2026, 1, 1, 9);
    expect(nextDueAt(due, "FREQ=WEEKLY;INTERVAL=2;FROM=DONE", at(2026, 1, 20, 22))).toBe(at(2026, 2, 3, 9));
    expect(nextDueAt(due, "FREQ=DAILY;FROM=DONE", at(2026, 1, 20, 3))).toBe(at(2026, 1, 21, 9));
    // Done early: still from that day.
    expect(nextDueAt(at(2026, 1, 30, 9), "FREQ=DAILY;INTERVAL=3;FROM=DONE", at(2026, 1, 20, 3))).toBe(at(2026, 1, 23, 9));
  });

  it("uses the person's own days", () => {
    const now = at(2000, 1, 1);
    // Friday 29 January 2027, 21:00 in New York (UTC-5) is already Saturday in UTC.
    const friday = Date.UTC(2027, 0, 30, 2);
    expect(nextDueAt(friday, "FREQ=MONTHLY;BYDAY=-1FR", now, -300)).toBe(Date.UTC(2027, 1, 27, 2));
    expect(nextDueAt(friday, "weekdays", now, -300)).toBe(Date.UTC(2027, 1, 2, 2));
    // Done at 22:00 on the 20th there, the 21st in UTC.
    expect(nextDueAt(Date.UTC(2026, 0, 1, 14), "FREQ=DAILY;FROM=DONE", Date.UTC(2026, 0, 21, 3), -300)).toBe(Date.UTC(2026, 0, 21, 14));
  });

  it("reads the time zone off a task due all day", () => {
    for (const offset of [-600, -300, 0, 60, 330, 600, 720]) expect(offsetOfAllDay(Date.UTC(2027, 0, 5, 9) - offset * 60000)).toBe(offset);
  });
});
