import { getGame } from "@/lib/games";
import { handle } from "@/lib/http";
import { GameError } from "@/lib/werewolf";

/** The full game for spectators, including roles and every thought. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const game = await getGame((await params).id);
    if (!game) throw new GameError("Game not found", 404);
    return game;
  }, "public, s-maxage=2, stale-while-revalidate=5");
}
