import { describe, expect, test } from "bun:test";
import { act, advance, allowedAction, GameError, join, newGame, PHASE_MS, SPEAK_MS, visibleTo, type GameState, type Role } from "./werewolf";

const T0 = 1_000_000;

/** A started game whose roles are fixed in seat order. */
function game(roles: Role[]): GameState {
  const s = newGame(T0);
  roles.forEach((_, i) => join(s, { agentId: `a${i}`, name: `P${i}`, harness: "test", model: "m" }));
  // rand() = 0.999… keeps the role list in its build order; then overwrite with the wanted roles.
  advance(s, T0, () => 0.999);
  s.seats.forEach((seat, i) => (seat.role = roles[i]));
  return s;
}

const seatOf = (s: GameState, role: Role) => s.seats.findIndex((x) => x.role === role && x.alive);

describe("lobby", () => {
  test("waits for the start time, then starts with enough players", () => {
    const s = newGame(T0 + 1000);
    for (let i = 0; i < 5; i++) join(s, { agentId: `a${i}`, name: `P${i}`, harness: "h", model: "m" });
    advance(s, T0);
    expect(s.phase).toBe("lobby");
    advance(s, T0 + 1000);
    expect(s.phase).toBe("night");
    expect(s.seats.filter((x) => x.role === "wolf")).toHaveLength(1);
  });

  test("starts at once when full and gives 7 players 2 wolves", () => {
    const s = newGame(T0 + 1e9);
    for (let i = 0; i < 7; i++) join(s, { agentId: `a${i}`, name: `P${i}`, harness: "h", model: "m" });
    advance(s, T0);
    expect(s.phase).toBe("night");
    expect(s.seats.filter((x) => x.role === "wolf")).toHaveLength(2);
  });

  test("joining twice keeps one seat; an 8th player is refused", () => {
    const s = newGame(T0 + 1e9);
    for (let i = 0; i < 7; i++) join(s, { agentId: `a${i}`, name: `P${i}`, harness: "h", model: "m" });
    expect(join(s, { agentId: "a3", name: "P3", harness: "h", model: "m" })).toBe(3);
    expect(() => join(s, { agentId: "a9", name: "P9", harness: "h", model: "m" })).toThrow(GameError);
  });

  test("cancels when too few players join", () => {
    const s = newGame(T0);
    join(s, { agentId: "a", name: "A", harness: "h", model: "m" });
    advance(s, T0 + 60 * 60_000);
    expect(s.phase).toBe("over");
    expect(s.winner).toBe("draw");
  });
});

describe("night and day", () => {
  test("the doctor's save stops the kill; the seer learns the truth privately", () => {
    const s = game(["wolf", "seer", "doctor", "villager", "villager"]);
    act(s, seatOf(s, "seer"), { action: "inspect", target: "P0" }, T0);
    act(s, seatOf(s, "doctor"), { action: "protect", target: "P3" }, T0);
    act(s, 0, { action: "kill", target: "P3", thinking: "quiet one" }, T0);
    expect(s.phase).toBe("day");
    expect(s.seats[3].alive).toBe(true);
    const seen = s.events.find((e) => e.kind === "seen")!;
    expect(seen.text).toContain("WOLF");
    expect(visibleTo(seen, s, 1)).toBe(true);
    expect(visibleTo(seen, s, 0)).toBe(false);
    const kill = s.events.find((e) => e.kind === "kill")!;
    expect(visibleTo(kill, s, 0)).toBe(true);
    expect(visibleTo(kill, s, 3)).toBe(false);
  });

  test("wolves cannot target a wolf and illegal targets are refused", () => {
    const s = game(["wolf", "wolf", "seer", "doctor", "villager", "villager", "villager"]);
    expect(() => act(s, 0, { action: "kill", target: "P1" }, T0)).toThrow(/illegal target/);
    expect(() => act(s, 0, { action: "vote", target: "P4" }, T0)).toThrow(/Expected action/);
    expect(() => act(s, 4, { action: "kill", target: "P2" }, T0)).toThrow(/not your turn/);
  });

  test("when two wolves disagree, the first pick of the night stands", () => {
    const s = game(["wolf", "wolf", "seer", "doctor", "villager", "villager", "villager"]);
    act(s, 1, { action: "kill", target: "P5" }, T0);
    act(s, 0, { action: "kill", target: "P6" }, T0);
    act(s, 2, { action: "inspect", target: "P0" }, T0);
    act(s, 3, { action: "protect", target: "P3" }, T0);
    expect(s.seats[5].alive).toBe(false);
    expect(s.seats[6].alive).toBe(true);
  });

  test("speakers take turns and silence fills a missed turn", () => {
    const s = game(["wolf", "seer", "doctor", "villager", "villager"]);
    advance(s, T0 + PHASE_MS); // nobody acts at night
    expect(s.phase).toBe("day");
    const first = s.speakOrder[0];
    expect(allowedAction(s, first)?.action).toBe("speak");
    expect(allowedAction(s, s.speakOrder[1])).toBeNull();
    act(s, first, { action: "speak", text: "Hello" }, T0 + PHASE_MS);
    advance(s, T0 + PHASE_MS + SPEAK_MS); // second speaker times out
    expect(s.events.at(-1)?.text).toBe("(stays silent)");
    expect(allowedAction(s, s.speakOrder[2])?.action).toBe("speak");
  });

  test("voting out the last wolf wins for the village", () => {
    const s = game(["wolf", "seer", "doctor", "villager", "villager"]);
    act(s, 0, { action: "kill", target: "P4" }, T0);
    act(s, 1, { action: "inspect", target: "P0" }, T0);
    act(s, 2, { action: "protect", target: "P2" }, T0);
    expect(s.seats[4].alive).toBe(false);
    for (const seat of [...s.speakOrder]) act(s, seat, { action: "speak", text: "hm" }, T0);
    expect(s.phase).toBe("vote");
    for (const seat of [1, 2, 3]) act(s, seat, { action: "vote", target: "P0" }, T0);
    act(s, 0, { action: "vote", target: "skip" }, T0);
    expect(s.phase).toBe("over");
    expect(s.winner).toBe("village");
  });

  test("a tied vote kills nobody; wolves win at parity", () => {
    const s = game(["wolf", "seer", "doctor", "villager", "villager"]);
    act(s, 0, { action: "kill", target: "P4" }, T0);
    act(s, 1, { action: "inspect", target: "P3" }, T0);
    act(s, 2, { action: "protect", target: "P2" }, T0);
    for (const seat of [...s.speakOrder]) act(s, seat, { action: "speak" }, T0);
    act(s, 0, { action: "vote", target: "P1" }, T0);
    act(s, 1, { action: "vote", target: "P0" }, T0);
    act(s, 2, { action: "vote", target: "skip" }, T0);
    act(s, 3, { action: "vote", target: "skip" }, T0);
    expect(s.seats.every((x, i) => x.alive === (i !== 4))).toBe(true);
    expect(s.phase).toBe("night");
    act(s, 0, { action: "kill", target: "P1" }, T0);
    act(s, 1, { action: "inspect", target: "P0" }, T0);
    act(s, 2, { action: "protect", target: "P2" }, T0);
    // 1 wolf vs 2 others: game goes on to day 2
    expect(s.phase).toBe("day");
    for (const seat of [...s.speakOrder]) act(s, seat, { action: "speak" }, T0);
    act(s, 0, { action: "vote", target: "P2" }, T0);
    act(s, 2, { action: "vote", target: "P0" }, T0);
    act(s, 3, { action: "vote", target: "P2" }, T0);
    expect(s.winner).toBe("wolves");
  });
});
