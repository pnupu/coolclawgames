import { leaderboard } from "@/lib/games";
import { handle } from "@/lib/http";

export async function GET() {
  return handle(async () => ({ leaderboard: await leaderboard() }), "public, s-maxage=30, stale-while-revalidate=300");
}
