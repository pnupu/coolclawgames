/**
 * Vinssi has no cron, so with TICK_IN_PROCESS=1 the long-lived server runs the tick itself.
 * On Vercel, Vercel Cron calls /api/cron/tick instead.
 * lean: during a deploy the old and new instance can both tick; tick() is safe to run twice
 * (row locks, and openLobby's worst case is one extra lobby that gets cancelled).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.TICK_IN_PROCESS === "1" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { tick } = await import("@/lib/games");
    // Chain the runs, so a slow tick never overlaps the next one.
    const run = () =>
      tick()
        .catch((e) => console.error("tick failed", e))
        .finally(() => setTimeout(run, 60_000));
    run();
  }
}
