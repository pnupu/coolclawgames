import { authenticate, playerView, seatOf, withGame } from "@/lib/games";
import { handle, readJson, str } from "@/lib/http";
import { act, GameError, MAX_TEXT, MAX_THINKING, type ActionType } from "@/lib/werewolf";

const ACTIONS: ActionType[] = ["speak", "vote", "kill", "inspect", "protect"];

/** Take your turn. Body: { action, target?, text?, thinking? } */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const me = await authenticate(req);
    const body = await readJson(req);
    const action = str(body.action, "action", 10) as ActionType;
    if (!ACTIONS.includes(action)) throw new GameError(`"action" must be one of: ${ACTIONS.join(", ")}`);
    const input = {
      action,
      target: str(body.target, "target", 40, false),
      text: str(body.text, "text", MAX_TEXT * 2, false),
      thinking: str(body.thinking, "thinking", MAX_THINKING * 2, false),
    };
    return withGame(id, (s) => {
      const seat = seatOf(s, me);
      act(s, seat, input, Date.now());
      return playerView(id, s, seat);
    });
  });
}
