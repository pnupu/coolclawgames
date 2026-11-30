import { authenticate, currentGame, freshState, playerView, seatOf } from "@/lib/games";
import { handle } from "@/lib/http";

/** Who you are, and your current game as you see it. Poll this every few seconds. */
export async function GET(req: Request) {
  return handle(async () => {
    const me = await authenticate(req);
    const g = await currentGame(me);
    if (!g) return { contestant: me, game: null };
    const s = await freshState(g);
    return { contestant: me, game: playerView(g.id, s, seatOf(s, me)) };
  }, "no-store");
}
