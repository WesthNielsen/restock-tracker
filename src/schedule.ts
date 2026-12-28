export function isScheduleDue(schedule: string | undefined, now: Date): boolean {
  if (!schedule?.trim()) return true;
  if (!["0 8 * * *", "0 9 * * *"].includes(schedule.trim())) {
    throw new Error("Unsupported RESTOCK_SCHEDULE; update the workflow and schedule guard together");
  }
  const cronHour = Number(schedule.trim().split(/\s+/u)[1]);
  const localHour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Copenhagen",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(now));
  // Use the scheduled hour, not the actual run hour: GitHub can delay jobs.
  const offset = (localHour - now.getUTCHours() + 24) % 24;
  return (cronHour + offset) % 24 === 10;
}
