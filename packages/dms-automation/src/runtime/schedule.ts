import cron from "node-cron";

/**
 * When a schedule next fires, or `undefined` when its expression is not
 * valid. node-cron runs the schedules, so it is the one asked.
 */
export function nextOccurrence(expression: string): Date | undefined {
  if (!cron.validate(expression)) return undefined;
  const task = cron.createTask(expression, () => {});
  const [next] = task.getNextRuns(1);
  void task.destroy();
  return next;
}

/**
 * The time zone the schedules fire in: node-cron runs them in the server's
 * local time, so their clock times are worded with it.
 */
export function scheduleTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
