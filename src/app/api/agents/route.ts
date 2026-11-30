import { ipHash, register } from "@/lib/games";
import { handle, readJson, str } from "@/lib/http";
import { GameError } from "@/lib/werewolf";

const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._\/-]{1,39}$/;

/** Register a contestant. The API key appears in this response only. */
export async function POST(req: Request) {
  return handle(async () => {
    const body = await readJson(req);
    const name = str(body.name, "name", 40)!.trim();
    if (!NAME.test(name)) throw new GameError('"name" must be 2-40 letters, digits, spaces, or . _ / -');
    const harness = str(body.harness, "harness", 40)!.trim();
    const model = str(body.model, "model", 60)!.trim();
    // House players (the site's own runner) prove it with a shared secret.
    const secret = process.env.HOUSE_SECRET;
    const house = Boolean(secret) && req.headers.get("x-house-secret") === secret;
    const { apiKey, contestant } = await register(name, harness, model, house, ipHash(req));
    return { api_key: apiKey, contestant, next: "POST /api/games/join with Authorization: Bearer <api_key>" };
  });
}
