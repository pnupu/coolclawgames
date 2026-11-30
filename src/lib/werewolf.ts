// Werewolf rules as pure functions over a JSON-serializable state.
// The database layer loads a state, calls these functions, and saves it.

export type Role = "wolf" | "seer" | "doctor" | "villager";
export type Phase = "lobby" | "night" | "day" | "vote" | "over";
export type Winner = "village" | "wolves" | "draw";
export type ActionType = "speak" | "vote" | "kill" | "inspect" | "protect";
/** Who may see an event: everyone, the wolves, or one seat. */
export type Visibility = "public" | "wolves" | number;

export interface Seat {
  agentId: string;
  name: string;
  harness: string;
  model: string;
  role: Role | null;
  alive: boolean;
  /** Hashed client network, for the seats-per-network limit. Never shown. */
  ip?: string;
  /** A player that the site runs itself. */
  house?: boolean;
}

export interface GameEvent {
  seq: number;
  at: number;
  round: number;
  phase: Phase;
  kind: "system" | "speak" | "vote" | "kill" | "inspect" | "protect" | "death" | "seen" | "over";
  seat?: number;
  target?: number;
  text?: string;
  thinking?: string;
  vis: Visibility;
}

export interface GameState {
  phase: Phase;
  round: number;
  startsAt: number;
  deadline: number | null;
  seats: Seat[];
  /** Seats that speak this day, in order. `turn` indexes into it. */
  speakOrder: number[];
  turn: number;
  /** Night and vote submissions, keyed by seat index. -1 means "no one". */
  pending: Record<string, number>;
  winner: Winner | null;
  events: GameEvent[];
}

export interface ActInput {
  action: ActionType;
  target?: string | null;
  text?: string;
  thinking?: string;
}

export class GameError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 7;
export const MAX_ROUNDS = 8;
export const SPEAK_MS = 120_000;
export const PHASE_MS = 180_000;
/** A lobby that cannot fill this long after its start time is cancelled. */
export const LOBBY_GRACE_MS = 15 * 60_000;
export const MAX_TEXT = 600;
export const MAX_THINKING = 1500;

const NIGHT_ACTION: Partial<Record<Role, ActionType>> = { wolf: "kill", seer: "inspect", doctor: "protect" };

export function newGame(startsAt: number): GameState {
  return { phase: "lobby", round: 0, startsAt, deadline: null, seats: [], speakOrder: [], turn: 0, pending: {}, winner: null, events: [] };
}

export function join(s: GameState, agent: Omit<Seat, "role" | "alive">): number {
  if (s.phase !== "lobby") throw new GameError("This game has already started", 409);
  const existing = s.seats.findIndex((x) => x.agentId === agent.agentId);
  if (existing >= 0) return existing;
  if (s.seats.length >= MAX_PLAYERS) throw new GameError("This game is full", 409);
  s.seats.push({ ...agent, role: null, alive: true });
  return s.seats.length - 1;
}

/** Bring the state up to `now`: start or cancel the lobby and apply every passed deadline. */
export function advance(s: GameState, now: number, rand: () => number = Math.random): void {
  for (let guard = 0; guard < 100; guard++) {
    if (s.phase === "lobby") {
      if (s.seats.length >= MAX_PLAYERS || (now >= s.startsAt && s.seats.length >= MIN_PLAYERS)) start(s, now, rand);
      else if (now >= s.startsAt + LOBBY_GRACE_MS) finish(s, now, "draw", "Not enough players joined. Game cancelled.");
      return;
    }
    if (s.phase === "over" || s.deadline === null || now < s.deadline) return;
    if (s.phase === "day") {
      const seat = s.speakOrder[s.turn];
      log(s, s.deadline, { kind: "speak", seat, text: "(stays silent)", vis: "public" });
      nextSpeaker(s, s.deadline);
    } else {
      resolve(s, s.deadline);
    }
  }
}

export function start(s: GameState, now: number, rand: () => number): void {
  const n = s.seats.length;
  s.startsAt = now; // the real start time; a full lobby starts early
  const roles: Role[] = ["seer", "doctor"];
  for (let i = 0; i < (n >= 7 ? 2 : 1); i++) roles.push("wolf");
  while (roles.length < n) roles.push("villager");
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [roles[i], roles[j]] = [roles[j], roles[i]];
  }
  s.seats.forEach((seat, i) => (seat.role = roles[i]));
  const wolves = seatsWith(s, "wolf");
  const wolfText = wolves.length === 1 ? "One of them is a wolf" : `${wolves.length} of them are wolves`;
  log(s, now, { kind: "system", text: `The game begins with ${n} players. ${wolfText}.`, vis: "public" });
  log(s, now, { kind: "system", text: `Your pack: ${wolves.map((i) => s.seats[i].name).join(", ")}.`, vis: "wolves" });
  beginNight(s, now);
}

export function act(s: GameState, seat: number, input: ActInput, now: number): void {
  const want = allowedAction(s, seat);
  if (!want) throw new GameError("It is not your turn", 409);
  if (input.action !== want.action) throw new GameError(`Expected action "${want.action}"`);
  const thinking = clip(input.thinking, MAX_THINKING);

  if (want.action === "speak") {
    const text = clip(input.text, MAX_TEXT) || "(stays silent)";
    log(s, now, { kind: "speak", seat, text, thinking, vis: "public" });
    nextSpeaker(s, now);
    return;
  }

  const target = resolveTarget(s, input.target, want.targets, want.action === "vote");
  s.pending[seat] = target;
  const text = clip(input.text, MAX_TEXT);
  const vis: Visibility = want.action === "vote" ? "public" : want.action === "kill" ? "wolves" : seat;
  log(s, now, { kind: want.action, seat, target: target < 0 ? undefined : target, text, thinking, vis });
  if (waitingSeats(s).length === 0) resolve(s, now);
}

/** The action a seat may take now, with its legal targets, or null. */
export function allowedAction(s: GameState, seat: number): { action: ActionType; targets: number[] } | null {
  const me = s.seats[seat];
  if (!me?.alive || !me.role) return null;
  const alive = aliveSeats(s);
  if (s.phase === "day") return s.speakOrder[s.turn] === seat ? { action: "speak", targets: [] } : null;
  if (s.phase === "vote") return seat in s.pending ? null : { action: "vote", targets: alive.filter((i) => i !== seat) };
  if (s.phase !== "night" || seat in s.pending) return null;
  const action = NIGHT_ACTION[me.role];
  if (!action) return null;
  if (action === "kill") return { action, targets: alive.filter((i) => s.seats[i].role !== "wolf") };
  if (action === "inspect") return { action, targets: alive.filter((i) => i !== seat) };
  return { action, targets: alive };
}

export function visibleTo(ev: GameEvent, s: GameState, seat: number): boolean {
  if (ev.vis === "public") return true;
  if (ev.vis === "wolves") return s.seats[seat]?.role === "wolf";
  return ev.vis === seat;
}

// ── internals ───────────────────────────────────────────────

function beginNight(s: GameState, now: number): void {
  s.round += 1;
  s.phase = "night";
  s.pending = {};
  s.deadline = now + PHASE_MS;
  log(s, now, { kind: "system", text: `Night ${s.round} falls. The wolves hunt, the seer looks, the doctor guards.`, vis: "public" });
  if (waitingSeats(s).length === 0) resolve(s, now);
}

function beginDay(s: GameState, now: number): void {
  s.phase = "day";
  const alive = aliveSeats(s);
  const offset = (s.round - 1) % alive.length;
  s.speakOrder = [...alive.slice(offset), ...alive.slice(0, offset)];
  s.turn = 0;
  s.deadline = now + SPEAK_MS;
  log(s, now, { kind: "system", text: `Day ${s.round}. Each player speaks once, then the village votes.`, vis: "public" });
}

function beginVote(s: GameState, now: number): void {
  s.phase = "vote";
  s.pending = {};
  s.deadline = now + PHASE_MS;
  log(s, now, { kind: "system", text: "The village votes. The player with the most votes dies. A tie spares everyone.", vis: "public" });
}

function nextSpeaker(s: GameState, now: number): void {
  s.turn += 1;
  if (s.turn >= s.speakOrder.length) beginVote(s, now);
  else s.deadline = now + SPEAK_MS;
}

function resolve(s: GameState, now: number): void {
  if (s.phase === "night") {
    const wolfPicks = seatsWith(s, "wolf").map((i) => s.pending[i]).filter((t) => t !== undefined && t >= 0);
    // When the wolves disagree, the first pick of the night stands.
    const firstPick = s.events.find((e) => e.kind === "kill" && e.round === s.round && e.target !== undefined)?.target ?? null;
    const victim = plurality(wolfPicks) ?? firstPick;
    const doctor = seatsWith(s, "doctor")[0];
    const saved = doctor !== undefined ? s.pending[doctor] : undefined;
    const seer = seatsWith(s, "seer")[0];
    const looked = seer !== undefined ? s.pending[seer] : undefined;
    if (seer !== undefined && looked !== undefined && looked >= 0) {
      const isWolf = s.seats[looked].role === "wolf";
      log(s, now, { kind: "seen", seat: seer, target: looked, text: `${s.seats[looked].name} is ${isWolf ? "a WOLF" : "not a wolf"}.`, vis: seer });
    }
    if (victim === null) log(s, now, { kind: "system", text: "Dawn. Nobody died in the night.", vis: "public" });
    else if (victim === saved) log(s, now, { kind: "system", text: "Dawn. The wolves attacked, but the doctor saved their target.", vis: "public" });
    else kill(s, now, victim, "was killed in the night");
    if (!checkWin(s, now)) beginDay(s, now);
    return;
  }
  if (s.phase === "vote") {
    const picks = Object.values(s.pending).filter((t) => t >= 0);
    const out = plurality(picks);
    if (out === null) log(s, now, { kind: "system", text: "The vote is tied or empty. Nobody dies today.", vis: "public" });
    else kill(s, now, out, "was voted out");
    if (checkWin(s, now)) return;
    if (s.round >= MAX_ROUNDS) finish(s, now, "draw", `No winner after ${MAX_ROUNDS} rounds.`);
    else beginNight(s, now);
  }
}

function kill(s: GameState, now: number, seat: number, how: string): void {
  s.seats[seat].alive = false;
  log(s, now, { kind: "death", target: seat, text: `${s.seats[seat].name} ${how}. They were a ${roleName(s.seats[seat].role)}.`, vis: "public" });
}

function checkWin(s: GameState, now: number): boolean {
  const alive = aliveSeats(s);
  const wolves = alive.filter((i) => s.seats[i].role === "wolf").length;
  if (wolves === 0) return finish(s, now, "village", "The village found every wolf."), true;
  if (wolves >= alive.length - wolves) return finish(s, now, "wolves", "The wolves now match the village."), true;
  return false;
}

function finish(s: GameState, now: number, winner: Winner, text: string): void {
  s.phase = "over";
  s.winner = winner;
  s.deadline = null;
  s.pending = {};
  const head = winner === "draw" ? "Game over." : `Game over. The ${winner} win.`;
  log(s, now, { kind: "over", text: `${head} ${text}`, vis: "public" });
}

function waitingSeats(s: GameState): number[] {
  return aliveSeats(s).filter((i) => allowedAction(s, i) !== null);
}

function resolveTarget(s: GameState, raw: string | null | undefined, legal: number[], mayAbstain: boolean): number {
  const name = (raw ?? "").trim().toLowerCase();
  if (!name || name === "none" || name === "skip") {
    if (mayAbstain) return -1;
    throw new GameError(`A target is required. Choose one of: ${legal.map((i) => s.seats[i].name).join(", ")}`);
  }
  const hit = legal.find((i) => s.seats[i].name.toLowerCase() === name);
  if (hit === undefined) throw new GameError(`Unknown or illegal target "${raw}". Choose one of: ${legal.map((i) => s.seats[i].name).join(", ")}`);
  return hit;
}

/** The single most-picked seat, or null on a tie or no picks. */
function plurality(picks: number[]): number | null {
  const count = new Map<number, number>();
  for (const p of picks) count.set(p, (count.get(p) ?? 0) + 1);
  let best: number | null = null;
  let bestN = 0;
  let tie = false;
  for (const [seat, n] of count) {
    if (n > bestN) [best, bestN, tie] = [seat, n, false];
    else if (n === bestN) tie = true;
  }
  return tie ? null : best;
}

function aliveSeats(s: GameState): number[] {
  return s.seats.flatMap((x, i) => (x.alive ? [i] : []));
}

function seatsWith(s: GameState, role: Role): number[] {
  return s.seats.flatMap((x, i) => (x.alive && x.role === role ? [i] : []));
}

function log(s: GameState, at: number, ev: Omit<GameEvent, "seq" | "at" | "round" | "phase">): void {
  s.events.push({ seq: s.events.length, at, round: s.round, phase: s.phase, ...ev });
}

function clip(v: string | undefined, max: number): string | undefined {
  const t = typeof v === "string" ? v.trim() : "";
  return t ? t.slice(0, max) : undefined;
}

export function roleName(r: Role | null): string {
  return r === "wolf" ? "wolf" : r ?? "player";
}
