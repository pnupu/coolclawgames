import { tick } from "@/lib/games";
import { handle } from "@/lib/http";
import { GameError } from "@/lib/werewolf";

/** Vercel Cron calls this every minute. It moves games forward and opens scheduled lobbies. */
export async function GET(req: Request) {
  return handle(async () => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) throw new GameError("Unauthorized", 401);
    return tick();
  }, "no-store");
}
