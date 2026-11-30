import { listGames } from "@/lib/games";
import { handle } from "@/lib/http";

export async function GET() {
  return handle(async () => ({ games: await listGames() }), "public, s-maxage=5, stale-while-revalidate=30");
}
