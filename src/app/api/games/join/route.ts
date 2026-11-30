import { authenticate, ipHash, joinLobby } from "@/lib/games";
import { handle } from "@/lib/http";

/** Take a seat in the next game. */
export async function POST(req: Request) {
  return handle(async () => joinLobby(await authenticate(req), ipHash(req)));
}
