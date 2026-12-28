import type { BlockText } from "@antelopejs/interface-dms/base/types";
import type { StepName, TriggerSummary } from "./describe";
import { scheduleTimeZone } from "./schedule";
import { isString } from "../types/guards";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const NUMBER = /^\d+$/;
const EVERY_N = /^\*\/(\d+)$/;
const TWO_DIGITS = 2;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const CRON = "dms_automation.cron";
const MS_PER_SECOND = 1000;
const MS_PER_TENTH = 100;
const TENTHS_PER_SECOND = 10;

/** The error a run failed with, or "Run failed" when it gave none. */
export function errorText(message: string | undefined): BlockText {
  return message || { key: "dms_automation.procedures.detail.runFailed" };
}

/** A duration as the run lists show it: "640 ms", "2.4 s", "2 min 6 s". */
export function durationText(ms: number | null): BlockText {
  if (ms === null) return "—";
  if (ms < MS_PER_SECOND) return `${ms} ms`;
  const tenths = Math.round(ms / MS_PER_TENTH) / TENTHS_PER_SECOND;
  if (tenths < SECONDS_PER_MINUTE) {
    return { key: "dms_automation.feed.seconds", params: { seconds: tenths } };
  }
  const seconds = Math.round(ms / MS_PER_SECOND);
  return {
    key: "dms_automation.feed.minutes",
    params: {
      minutes: Math.floor(seconds / SECONDS_PER_MINUTE),
      seconds: seconds % SECONDS_PER_MINUTE,
    },
  };
}

function pad(value: string): string {
  return value.padStart(TWO_DIGITS, "0");
}

type CronFields = [string, string, string, string, string];

/**
 * A cron expression split in its five fields (minute to day of week), with
 * its seconds field: "0" when it has none.
 */
function cronFields(
  expression: string,
): { seconds: string; fields: CronFields } | null {
  const parts = expression.trim().split(/\s+/);
  if (hasSecondsField(parts)) {
    const [seconds, ...fields] = parts;
    return { seconds, fields };
  }
  return hasFiveFields(parts) ? { seconds: "0", fields: parts } : null;
}

function hasFiveFields(parts: string[]): parts is CronFields {
  return parts.length === 5;
}

function hasSecondsField(parts: string[]): parts is [string, ...CronFields] {
  return parts.length === 6;
}

/**
 * The N of a field that fires every N (`*` or `*\/N`), or null when N does not
 * divide `cycle`: `*\/45` minutes fires at :00 and :45, not every 45 minutes.
 */
function everyOf(field: string, cycle: number): number | null {
  const n = field === "*" ? 1 : Number(EVERY_N.exec(field)?.[1]);
  return cycle % n === 0 ? n : null;
}

/** The shapes that fire several times a minute: every second, every N seconds. */
function secondsText(seconds: string, fields: CronFields): BlockText | null {
  if (fields.some((field) => field !== "*")) return null;
  const every = everyOf(seconds, SECONDS_PER_MINUTE);
  if (every === null) return null;
  return every === 1
    ? { key: `${CRON}.everySecond` }
    : { key: `${CRON}.everySeconds`, params: { n: String(every) } };
}

/** The shapes that repeat within the hour or every few hours, any day. */
function repeatingText([minute, hour]: CronFields): BlockText | null {
  const minutes = everyOf(minute, MINUTES_PER_HOUR);
  const hours = everyOf(hour, HOURS_PER_DAY);
  if (minutes !== null && hours === 1) {
    return minutes === 1
      ? { key: `${CRON}.everyMinute` }
      : { key: `${CRON}.everyMinutes`, params: { n: String(minutes) } };
  }
  if (!NUMBER.test(minute) || hours === null) return null;
  if (hours === 1) {
    return { key: `${CRON}.hourly`, params: { minute: pad(minute) } };
  }
  const n = String(hours);
  return Number(minute) === 0
    ? { key: `${CRON}.everyHours`, params: { n } }
    : { key: `${CRON}.everyHoursAt`, params: { n, minute: pad(minute) } };
}

/**
 * The shapes that fire once a day: every day, on weekdays, on one day. The
 * time is the scheduler's, so its time zone is named after it.
 */
function dailyText(
  [minute, hour, , , dayOfWeek]: CronFields,
  timeZone: string,
): BlockText | null {
  if (!NUMBER.test(minute) || !NUMBER.test(hour)) return null;
  const time = `${pad(hour)}:${pad(minute)} (${timeZone})`;
  if (dayOfWeek === "*") return { key: `${CRON}.daily`, params: { time } };
  if (dayOfWeek === "1-5") return { key: `${CRON}.weekdays`, params: { time } };
  const day = NUMBER.test(dayOfWeek)
    ? WEEKDAYS[Number(dayOfWeek) % WEEKDAYS.length]
    : undefined;
  if (!day) return null;
  return {
    key: `${CRON}.weekly`,
    params: { day: { key: `${CRON}.days.${day}` }, time },
  };
}

/**
 * A cron expression in words for the common shapes ("Every 15 minutes",
 * "Every day at 02:00 (Europe/Brussels)", "Mondays at 09:00 (UTC)"), the
 * expression itself otherwise. Clock times are in `timeZone`, the zone the
 * schedules fire in.
 */
export function cronText(
  expression: string,
  timeZone: string = scheduleTimeZone(),
): BlockText {
  const parsed = cronFields(expression);
  if (!parsed) return expression;
  const { seconds, fields } = parsed;
  if (!NUMBER.test(seconds) || Number(seconds) !== 0) {
    return secondsText(seconds, fields) ?? expression;
  }
  const [, , dayOfMonth, month, dayOfWeek] = fields;
  if (dayOfMonth !== "*" || month !== "*") return expression;
  const text =
    dayOfWeek === "*"
      ? (repeatingText(fields) ?? dailyText(fields, timeZone))
      : dailyText(fields, timeZone);
  return text ?? expression;
}

/**
 * What starts a procedure or a run, in a few words: the webhook's method and
 * path, the schedule in words (in the zone the summary names, else the
 * server's), or the trigger's name.
 */
export function triggerText(
  trigger: TriggerSummary | null | undefined,
): BlockText {
  if (!trigger) return "$dms_automation.trigger.none";
  if (trigger.path) return `${trigger.method ?? "POST"} ${trigger.path}`;
  if (trigger.cron) return cronText(trigger.cron, trigger.timeZone);
  return trigger.typeName;
}

/** A trigger with the text it reads as, for a page that lists it. */
export function withTriggerText<T extends TriggerSummary>(
  trigger: T,
): T & { text: BlockText } {
  return { ...trigger, text: triggerText(trigger) };
}

/**
 * The trigger's type under its settings ("Webhook" under "POST /hooks/x"), or
 * nothing when the first line already names the type.
 */
export function triggerTypeText(
  trigger: TriggerSummary | null | undefined,
): BlockText | null {
  if (!trigger || (!trigger.path && !trigger.cron)) return null;
  return trigger.typeName;
}

/** A step's name: its label, else its type's name, else its id. */
export function stepText(step: StepName | null | undefined): BlockText | null {
  if (!step?.nodeId) return null;
  return step.label ?? step.typeName ?? step.nodeId;
}

/**
 * A text as a composed-text parameter: a `$`-prefixed i18n key becomes a
 * nested `ComposedText`, since a string parameter is inserted as written.
 */
export function asParam(text: BlockText): BlockText {
  return isString(text) && text.startsWith("$") ? { key: text.slice(1) } : text;
}
