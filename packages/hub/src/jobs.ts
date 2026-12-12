import type { Pool } from "pg";

export function startEventRetention(pool: Pool): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const schedule = (): void => {
    if (stopped) return;
    const now = new Date();
    const nextRun = new Date(now);
    nextRun.setUTCHours(3, 0, 0, 0);
    if (nextRun <= now) nextRun.setUTCDate(nextRun.getUTCDate() + 1);
    timer = setTimeout(() => {
      void pool.query("DELETE FROM events WHERE received_at < now() - interval '14 days'")
        .then(schedule, () => {
          if (!stopped) timer = setTimeout(schedule, 60_000);
        });
    }, nextRun.getTime() - now.getTime());
  };

  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}