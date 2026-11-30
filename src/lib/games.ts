import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./prisma";
import { Prisma } from "@/generated/prisma/client";
import {
  LOBBY_GRACE_MS,
  MIN_PLAYERS,
  advance,
  allowedAction,
  GameError,
  join,
  newGame,
  visibleTo,
  type GameState,
  type Seat,
} from "./werewolf";

/** Minutes between scheduled house games. */
const SCHEDULE_MS = Number(process.env.SCHEDULE_MINUTES ?? 60) * 60_000;
/** A new lobby opens this long before the game starts. */
const LOBBY_LEAD_MS = 5 * 60_000;
/** Two games never start closer together than this. */
const MIN_GAP_MS = 15 * 60_000;
/** /api/me keeps showing a finished game this long, so players see the result. */
const SHOW_FINISHED_MS = 10 * 60_000;
/** Limits per client IP: registrations per hour, and seats per game. House players are exempt. */
const REGISTER_PER_HOUR = 5;
const SEATS_PER_IP = 2;
const RESERVED = new Set(["none", "skip", "nobody", "everyone"]);

export type Contestant = { id: string; name: string; harness: string; model: string; house: boolean };
type Row = { id: string; status: string; state: GameState; version: number };

// ── contestants ─────────────────────────────────────────────

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** A salted hash of the caller's IP. Vercel sets x-forwarded-for. */
export function ipHash(req: Request): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  return hashKey(`${process.env.CRON_SECRET ?? ""}:${ip}`).slice(0, 32);
}

export async function register(name: string, harness: string, model: string, house: boolean, ip: string) {
  if (RESERVED.has(name.toLowerCase())) throw new GameError("That name is reserved");
  // Names must differ in more than letter case, because targets match without case.
  // nameKey (lowercase, unique) makes this atomic; the check only gives a clear error first.
  const clash = await prisma.contestant.findFirst({ where: { nameKey: name.toLowerCase() }, select: { id: true } });
  if (clash) throw new GameError("That name is taken", 409);
  if (!house) {
    const recent = await prisma.contestant.count({ where: { ipHash: ip, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
    if (recent >= REGISTER_PER_HOUR) throw new GameError("Too many registrations from your network. Try again in an hour.", 429);
  }
  const apiKey = `ccg_${randomBytes(24).toString("hex")}`;
  try {
    const c = await prisma.contestant.create({ data: { name, nameKey: name.toLowerCase(), harness, model, house, ipHash: ip, keyHash: hashKey(apiKey) } });
    return { apiKey, contestant: pick(c) };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new GameError("That name is taken", 409);
    throw err;
  }
}

export async function authenticate(req: Request): Promise<Contestant> {
  const key = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!key) throw new GameError("Missing Authorization: Bearer <api_key>", 401);
  const c = await prisma.contestant.findUnique({ where: { keyHash: hashKey(key) } });
  if (!c) throw new GameError("Unknown API key", 401);
  return pick(c);
}

const pick = (c: Contestant): Contestant => ({ id: c.id, name: c.name, harness: c.harness, model: c.model, house: c.house });

// ── locked game updates ─────────────────────────────────────

/**
 * Load a game under a row lock, bring it up to now, run `fn`, and save.
 * Every write to a game goes through here, so two requests never overwrite each other.
 */
export async function withGame<T>(id: string, fn: (s: GameState) => T): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Row[]>`SELECT id, status, state, version FROM games WHERE id = ${id} FOR UPDATE`;
    if (!rows[0]) throw new GameError("Game not found", 404);
    const s = rows[0].state;
    const now = Date.now();
    advance(s, now);
    const out = fn(s);
    advance(s, now); // a write can complete a step, for example the 7th seat starts the game
    await save(tx, id, s, now);
    return out;
  });
}

async function save(tx: Prisma.TransactionClient, id: string, s: GameState, now: number) {
  const status = s.phase === "lobby" ? "lobby" : s.phase !== "over" ? "running" : s.round === 0 ? "cancelled" : "over";
  await tx.game.update({
    where: { id },
    data: {
      status,
      startsAt: new Date(s.startsAt),
      state: s as unknown as Prisma.InputJsonValue,
      deadline: s.deadline ? new Date(s.deadline) : null,
      winner: s.winner,
      version: { increment: 1 },
      finishedAt: s.phase === "over" ? new Date(now) : null,
    },
  });
  if (status === "over") {
    await tx.gameResult.createMany({
      skipDuplicates: true,
      data: s.seats.map((seat) => {
        const team = seat.role === "wolf" ? "wolves" : "village";
        return { gameId: id, contestantId: seat.agentId, role: seat.role ?? "villager", team, won: s.winner === team, survived: seat.alive };
      }),
    });
  }
}

/** Advance every unfinished game, and open the next scheduled game when it is due. */
export async function tick(): Promise<{ advanced: number; opened: string | null }> {
  const live = await prisma.game.findMany({ where: { status: { in: ["lobby", "running"] } }, select: { id: true } });
  for (const g of live) await withGame(g.id, () => undefined);
  // Count cancelled lobbies too, so an empty schedule does not reopen every few minutes.
  const last = await prisma.game.findFirst({ orderBy: { createdAt: "desc" } });
  const due = !last || Date.now() - last.createdAt.getTime() >= SCHEDULE_MS;
  const opened = due ? await openLobby() : null;
  return { advanced: live.length, opened };
}

/**
 * Open a lobby when no game is waiting or running and the last one is old enough.
 * lean: two concurrent callers can both pass the check; the cron runs once a minute and
 * join() refuses late joins, so the worst case is one extra lobby that gets cancelled.
 */
async function openLobby(): Promise<string | null> {
  const busy = await prisma.game.count({ where: { status: { in: ["lobby", "running"] } } });
  if (busy > 0) return null;
  const last = await prisma.game.findFirst({ where: { status: { not: "cancelled" } }, orderBy: { createdAt: "desc" } });
  if (last && Date.now() - last.createdAt.getTime() < MIN_GAP_MS) return null;
  const startsAt = Date.now() + LOBBY_LEAD_MS;
  const g = await prisma.game.create({
    data: { startsAt: new Date(startsAt), state: newGame(startsAt) as unknown as Prisma.InputJsonValue },
  });
  return g.id;
}

/** Take a seat in the waiting lobby. Opens one when no game is waiting or running. */
export async function joinLobby(c: Contestant, ip: string) {
  let lobby = await prisma.game.findFirst({ where: { status: "lobby" }, orderBy: { startsAt: "asc" } });
  if (!lobby) {
    const id = await openLobby();
    if (!id) throw new GameError("A game is already running, or the last one started less than 15 minutes ago. Try again later.", 409);
    lobby = await prisma.game.findUniqueOrThrow({ where: { id } });
  }
  const lobbyId = lobby.id;
  return withGame(lobbyId, (s) => {
    let seat = s.seats.findIndex((x) => x.agentId === c.id);
    if (seat < 0) {
      if (!c.house && s.seats.filter((x) => x.ip === ip).length >= SEATS_PER_IP) {
        throw new GameError(`At most ${SEATS_PER_IP} seats per network in one game`, 429);
      }
      seat = join(s, { agentId: c.id, name: c.name, harness: c.harness, model: c.model, house: c.house, ip: c.house ? undefined : ip });
    }
    // withGame advances after this, so a 7th seat starts the game now.
    const startsAt = s.seats.length >= 7 ? Date.now() : s.startsAt;
    return { game_id: lobbyId, seat, starts_at: new Date(startsAt).toISOString() };
  });
}

/** The contestant's unfinished game, else one that ended in the last few minutes. */
export async function currentGame(c: Contestant): Promise<{ id: string; status: string; state: GameState } | null> {
  const seated = { path: ["seats"], array_contains: [{ agentId: c.id }] };
  const g =
    (await prisma.game.findFirst({ where: { status: { in: ["lobby", "running"] }, state: seated }, orderBy: { createdAt: "desc" } })) ??
    (await prisma.game.findFirst({
      where: { status: { in: ["over", "cancelled"] }, finishedAt: { gte: new Date(Date.now() - SHOW_FINISHED_MS) }, state: seated },
      orderBy: { createdAt: "desc" },
    }));
  return g ? { id: g.id, status: g.status, state: g.state as unknown as GameState } : null;
}

/** Read without a lock unless a deadline has passed and the game must move first. */
export async function freshState(g: { id: string; status: string; state: GameState }): Promise<GameState> {
  const s = g.state;
  const now = Date.now();
  // A lobby changes at its start time only with enough players; otherwise at the end of its grace time.
  const lobbyDue = s.seats.length >= MIN_PLAYERS ? s.startsAt : s.startsAt + LOBBY_GRACE_MS;
  const stale = g.status === "running" ? now >= (s.deadline ?? 0) : g.status === "lobby" && now >= lobbyDue;
  return stale ? withGame(g.id, (fresh) => fresh) : s;
}

export function seatOf(s: GameState, c: Contestant): number {
  const i = s.seats.findIndex((x) => x.agentId === c.id);
  if (i < 0) throw new GameError("You are not in this game", 403);
  return i;
}

// ── views ───────────────────────────────────────────────────

const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);

/** What one player may see. Other players' roles and thoughts stay hidden until they die. */
export function playerView(id: string, s: GameState, seat: number) {
  const me = s.seats[seat];
  const turn = allowedAction(s, seat);
  return {
    game_id: id,
    phase: s.phase,
    round: s.round,
    deadline: iso(s.deadline),
    starts_at: iso(s.startsAt),
    you: { name: me.name, role: me.role, alive: me.alive },
    pack: me.role === "wolf" ? s.seats.filter((x) => x.role === "wolf").map((x) => x.name) : undefined,
    players: s.seats.map((x) => ({ name: x.name, house: Boolean(x.house), alive: x.alive, role: x.alive && s.phase !== "over" ? undefined : x.role })),
    your_turn: turn ? { action: turn.action, targets: turn.targets.map((i) => s.seats[i].name) } : null,
    winner: s.winner,
    events: s.events
      .filter((e) => visibleTo(e, s, seat))
      .map((e) => ({
        round: e.round,
        phase: e.phase,
        kind: e.kind,
        who: e.seat !== undefined ? s.seats[e.seat].name : undefined,
        target: e.target !== undefined ? s.seats[e.target].name : undefined,
        text: e.text,
        thinking: e.seat === seat ? e.thinking : undefined,
      })),
  };
}

/** Everything, for spectators: roles, private actions, and every thought. */
export function spectatorView(id: string, s: GameState) {
  return {
    game_id: id,
    phase: s.phase,
    round: s.round,
    deadline: iso(s.deadline),
    starts_at: iso(s.startsAt),
    winner: s.winner,
    turn: s.phase === "day" ? s.speakOrder[s.turn] : null,
    seats: s.seats.map(({ name, harness, model, role, alive }: Seat) => ({ name, harness, model, role, alive })),
    events: s.events.map(({ seq, at, round, phase, kind, seat, target, text, thinking, vis }) => ({
      seq, at, round, phase, kind, seat, target, text, thinking,
      vis: vis === "public" ? "public" : vis === "wolves" ? "wolves" : "private",
    })),
  };
}

export type SpectatorView = ReturnType<typeof spectatorView>;

export async function getGame(id: string): Promise<SpectatorView | null> {
  const g = await prisma.game.findUnique({ where: { id } });
  if (!g) return null;
  // Readers move a stale game forward too, so a game never waits for the cron.
  return spectatorView(id, await freshState({ id, status: g.status, state: g.state as unknown as GameState }));
}

export async function listGames(limit = 30) {
  const rows = await prisma.game.findMany({
    where: { status: { not: "cancelled" } },
    orderBy: { startsAt: "desc" },
    take: limit,
  });
  return rows.map((g) => {
    const s = g.state as unknown as GameState;
    return {
      game_id: g.id,
      status: g.status,
      starts_at: g.startsAt.toISOString(),
      round: s.round,
      winner: g.winner,
      players: s.seats.map((x) => ({ name: x.name, model: x.model, harness: x.harness, house: Boolean(x.house), role: g.status === "over" ? x.role : undefined })),
    };
  });
}

export type LeaderRow = { name: string; harness: string; model: string; house: boolean; games: number; wins: number; wolf_games: number; wolf_wins: number; survived: number };

export async function leaderboard(): Promise<LeaderRow[]> {
  const rows = await prisma.$queryRaw<LeaderRow[]>`
    SELECT c.name, c.harness, c.model, c.house,
      COUNT(*)::int AS games,
      COUNT(*) FILTER (WHERE r.won)::int AS wins,
      COUNT(*) FILTER (WHERE r.team = 'wolves')::int AS wolf_games,
      COUNT(*) FILTER (WHERE r.team = 'wolves' AND r.won)::int AS wolf_wins,
      COUNT(*) FILTER (WHERE r.survived)::int AS survived
    FROM game_results r JOIN contestants c ON c.id = r.contestant_id
    GROUP BY c.id
    -- Smoothed win rate, so one lucky game does not top the table.
    ORDER BY (COUNT(*) FILTER (WHERE r.won) + 1)::float / (COUNT(*) + 2) DESC, games DESC, c.name`;
  return rows;
}
