/**
 * Component: Task recurrence (advance dueAt on completion)
 * Documentation: documentation/frontend/pages/tasks/tasks.md
 */

export const RECURRENCES = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"];

const DAY_MS = 86400000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const UNITS = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" };
const WORDS = {
  daily: { unit: "day", every: 1 },
  weekdays: { unit: "weekday", every: 1 },
  weekly: { unit: "week", every: 1 },
  monthly: { unit: "month", every: 1 },
  yearly: { unit: "year", every: 1 },
};
// Like an event's rrule: every so many units, a month's nth (1 to 4) or last (-1) weekday, and FROM=DONE (ours) to count
// from the day the task was finished instead of the day it was due.
const RULE = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=([1-9]\d{0,2}))?(?:;BYDAY=(-1|[1-4])(SU|MO|TU|WE|TH|FR|SA))?(;FROM=DONE)?$/;

function parse(value) {
  if (typeof value !== "string") return null;
  if (Object.hasOwn(WORDS, value)) return WORDS[value];
  const m = RULE.exec(value);
  if (!m || (m[3] && m[1] !== "MONTHLY")) return null;
  return { unit: UNITS[m[1]], every: Number(m[2] ?? 1), nth: m[3] ? Number(m[3]) : null, weekday: m[4] ? WEEKDAYS.indexOf(m[4]) : null, fromDone: Boolean(m[5]) };
}

export function isRecurrence(value) {
  return value === "none" || parse(value) !== null;
}

// Stored as NULL for "none" so that unset and none are one state.
export function normalizeRecurrence(value) {
  return parse(value) ? value : null;
}

export function isRepeating(recurrence) {
  return parse(recurrence) !== null;
}

// Calendar months, clamping the day (Jan 31 + 1 month = Feb 28/29).
function addMonths(ms, months) {
  const base = new Date(ms);
  const target = new Date(ms);
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(base.getUTCDate(), lastDay));
  return target.getTime();
}

// The nth (or last) weekday of the month `ms` is in, at the same time of day.
function nthWeekday(ms, nth, weekday) {
  const day = new Date(ms);
  if (nth > 0) {
    day.setUTCDate(1);
    day.setUTCDate(1 + ((weekday - day.getUTCDay() + 7) % 7) + (nth - 1) * 7);
  } else {
    day.setUTCMonth(day.getUTCMonth() + 1, 0);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() - weekday + 7) % 7));
  }
  return day.getTime();
}

function stepOnce(ms, rule) {
  switch (rule.unit) {
    case "day":
      return ms + rule.every * DAY_MS;
    case "weekday": {
      let next = ms + DAY_MS;
      while ([0, 6].includes(new Date(next).getUTCDay())) {
        next += DAY_MS;
      }
      return next;
    }
    case "week":
      return ms + rule.every * 7 * DAY_MS;
    case "month": {
      if (rule.nth === null || rule.nth === undefined) return addMonths(ms, rule.every);
      const here = nthWeekday(ms, rule.nth, rule.weekday);
      return here > ms ? here : nthWeekday(addMonths(ms, rule.every), rule.nth, rule.weekday);
    }
    default:
      return addMonths(ms, rule.every * 12);
  }
}

/** Minutes from UTC, as far as an all-day task tells: it is due at 09:00 where the person is. */
export function offsetOfAllDay(dueAt) {
  const offset = 540 - Math.floor((((dueAt % DAY_MS) + DAY_MS) % DAY_MS) / 60000);
  return offset < -719 ? offset + 1440 : offset;
}

/**
 * The first occurrence after `dueAt` that is still in the future, so an overdue task completed today lands on its next
 * future occurrence. Days and weekdays are those of the person, `offset` minutes from UTC.
 */
export function nextDueAt(dueAt, recurrence, now = Date.now(), offset = 0) {
  const rule = parse(recurrence);
  if (!rule) return dueAt;
  const shift = offset * 60000;
  let from = dueAt + shift;
  if (rule.fromDone) {
    // The day it was finished, at the time of day it was due.
    from = Math.floor((now + shift) / DAY_MS) * DAY_MS + (((from % DAY_MS) + DAY_MS) % DAY_MS);
  }
  let next = stepOnce(from, rule);
  for (let guard = 0; next <= now + shift && guard < 10000; guard += 1) {
    next = stepOnce(next, rule);
  }
  return next - shift;
}
