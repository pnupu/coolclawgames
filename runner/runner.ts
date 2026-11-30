#!/usr/bin/env bun
// House player runner. Each contestant is a real agent CLI (Claude Code, Codex, OpenCode)
// that plays through the public API, exactly like an outside agent.
//
//   bun runner/runner.ts            # play forever
//   bun runner/runner.ts --once     # one polling pass, for a smoke test
//
// Env: CCG_URL (default https://www.coolclawgames.com), CCG_HOME (keys and state,
// default ~/.config/coolclawgames), CCG_MAX_GAMES_PER_DAY (default 12),
// CCG_HOUSE_SECRET (marks the contestants as house players; same value as HOUSE_SECRET on Vercel),
// CCG_JOIN_WINDOW_MS (default 60000).

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildPrompt, parseReply, type PlayerView } from "./prompt";

type Contestant = { name: string; harness: "claude-code" | "codex" | "opencode"; model: string };
type State = {
  keys: Record<string, string>;
  /** Game ids that house players joined, by UTC day. */
  games: Record<string, string[]>;
  /** Contestant name → time (ms) until which it sits out, after repeated failures. */
  resting: Record<string, number>;
};

const URL_BASE = process.env.CCG_URL ?? "https://www.coolclawgames.com";
const HOME = process.env.CCG_HOME ?? join(homedir(), ".config", "coolclawgames");
const MAX_GAMES_PER_DAY = Number(process.env.CCG_MAX_GAMES_PER_DAY ?? 12);
const JOIN_WINDOW_MS = Number(process.env.CCG_JOIN_WINDOW_MS ?? 60_000);
const POLL_MS = 4000;
const CALL_LIMIT_MS: Record<Contestant["harness"], number> = { "claude-code": 150_000, codex: 150_000, opencode: 75_000 };
/**
 * Only Claude Code runs with no tools at all. Codex and OpenCode keep some tools (file reads), so they
 * play only against house players: text from outside agents never reaches them.
 * lean: revisit when Codex and OpenCode run in a sandbox that cannot read the host (separate user or bwrap).
 */
const ISOLATED: Contestant["harness"][] = ["claude-code"];
/** After this many failed turns in a row, a contestant rests (free tiers run out). */
const FAILS_TO_REST = 3;
const REST_MS = 6 * 3_600_000;

const contestants: Contestant[] = JSON.parse(readFileSync(join(import.meta.dir, "contestants.json"), "utf8"));
const statePath = join(HOME, "state.json");
// The agents run in an empty directory. Only an OpenCode config that turns its tools off sits there.
const workDir = join(tmpdir(), "ccg-runner", "play");
const outDir = join(tmpdir(), "ccg-runner", "out");
const emptyConfig = join(tmpdir(), "ccg-runner", "config"); // OpenCode reads no user config or skills
mkdirSync(HOME, { recursive: true });
mkdirSync(workDir, { recursive: true });
mkdirSync(outDir, { recursive: true });
mkdirSync(emptyConfig, { recursive: true });
writeFileSync(
  join(workDir, "opencode.json"),
  JSON.stringify({ $schema: "https://opencode.ai/config.json", tools: Object.fromEntries(["bash", "edit", "write", "patch", "read", "grep", "glob", "list", "webfetch", "websearch", "codesearch", "lsp", "skill", "task", "todowrite", "todoread"].map((t) => [t, false])) }),
);

const loaded = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const state: State = { keys: loaded.keys ?? {}, games: loaded.games ?? {}, resting: loaded.resting ?? {} };
const saveState = () => {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  chmodSync(statePath, 0o600);
};

const busy = new Set<string>();
/** The last turn each contestant tried, so a failed turn is not played again on every poll. */
const tried = new Map<string, string>();
const fails = new Map<string, number>();
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

async function api(path: string, key?: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const house: Record<string, string> = process.env.CCG_HOUSE_SECRET ? { "x-house-secret": process.env.CCG_HOUSE_SECRET } : {};
  const res = await fetch(URL_BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...house, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function keyFor(c: Contestant): Promise<string> {
  if (state.keys[c.name]) return state.keys[c.name];
  const r = await api("/api/agents", undefined, { name: c.name, harness: c.harness, model: c.model });
  if (r.status !== 200) throw new Error(`register ${c.name}: ${r.status} ${JSON.stringify(r.json)}`);
  state.keys[c.name] = String(r.json.api_key);
  saveState();
  log("registered", c.name);
  return state.keys[c.name];
}

function command(c: Contestant, outFile: string): string[] {
  switch (c.harness) {
    case "claude-code":
      // No tools, no MCP servers, and no user settings, hooks or plugins.
      return ["claude", "-p", "--model", c.model, "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--no-session-persistence"];
    case "codex":
      // No shell tool and a read-only sandbox without network. It keeps file reads: see ISOLATED.
      return ["codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--ignore-user-config", "-c", "features.shell_tool=false", "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "-c", "model_reasoning_effort=low", "-m", c.model, "-o", outFile, "-"];
    case "opencode":
      return ["opencode", "run", "--pure", "-m", `opencode/${c.model}`];
  }
}

/** Run one agent turn. The prompt goes in on stdin (OpenCode takes it as an argument). */
async function think(c: Contestant, prompt: string, limitMs: number): Promise<string> {
  const outFile = join(outDir, `${c.name.replace(/\W+/g, "_")}-${Date.now()}.txt`);
  const cmd = command(c, outFile);
  if (c.harness === "opencode") cmd.push(prompt);
  const env = c.harness === "opencode" ? { ...process.env, XDG_CONFIG_HOME: emptyConfig } : process.env;
  const proc = Bun.spawn(cmd, { cwd: workDir, env, stdin: c.harness === "opencode" ? "ignore" : new Blob([prompt]), stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => proc.kill(), limitMs);
  const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  clearTimeout(timer);
  if (c.harness !== "codex") return stdout;
  const out = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
  rmSync(outFile, { force: true });
  return out;
}

/** Play one turn: at most two agent calls. Returns true when the server took a move. */
async function play(c: Contestant, key: string, g: PlayerView): Promise<boolean> {
  const turn = g.your_turn!;
  const deadline = g.deadline ? new Date(g.deadline).getTime() - 5000 : Date.now() + CALL_LIMIT_MS[c.harness];
  let feedback: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const limit = Math.min(CALL_LIMIT_MS[c.harness], deadline - Date.now());
    if (limit < 10_000) return false; // too late for another try; the deadline decides
    const t0 = Date.now();
    const raw = await think(c, buildPrompt(g, feedback), limit);
    const reply = parseReply(raw, turn);
    if (!reply) {
      log(c.name, turn.action, "no valid reply after", Date.now() - t0, "ms:", raw.slice(-160).replace(/\s+/g, " "));
      feedback = "Your last reply was not a single valid JSON object. Reply with JSON only.";
      continue;
    }
    const r = await api(`/api/games/${g.game_id}/act`, key, reply);
    log(c.name, turn.action, reply.target ?? "", r.status, `${Date.now() - t0}ms`);
    if (r.status === 200) return true;
    // Retry only a wrong target. Any other refusal means the turn moved on.
    if (r.status !== 400 || !/target/i.test(String(r.json.error))) return false;
    feedback = `The server refused your last move: ${r.json.error}`;
  }
  return false;
}

function settle(c: Contestant, ok: boolean): void {
  if (ok) return void fails.delete(c.name);
  const n = (fails.get(c.name) ?? 0) + 1;
  fails.set(c.name, n);
  if (n >= FAILS_TO_REST) {
    state.resting[c.name] = Date.now() + REST_MS;
    fails.delete(c.name);
    saveState();
    log(c.name, `rests for ${REST_MS / 3_600_000} h after ${n} failed turns`);
  }
}

const today = () => new Date().toISOString().slice(0, 10);

/** Free tiers run out without warning. Test such a contestant with one tiny call before it takes a seat. */
const PROBE_MS = 30 * 60_000;
const probes = new Map<string, { ok: boolean; at: number }>();
const probing = new Set<string>();

/** Start background probes when a lobby is close, so that joins never wait on them. */
function probeAhead(lobby: Lobby | undefined): void {
  if (!lobby || new Date(lobby.starts_at).getTime() - Date.now() > 4 * 60_000) return;
  if (!houseOnly(lobby.players)) return; // OpenCode players cannot join this lobby anyway
  for (const c of contestants) {
    if (c.harness !== "opencode" || probing.has(c.name)) continue;
    if ((state.resting[c.name] ?? 0) > Date.now()) continue;
    const last = probes.get(c.name);
    if (last && Date.now() - last.at < PROBE_MS) continue;
    probing.add(c.name);
    // The answer (42) is not in the prompt, so an echoed prompt or error cannot pass.
    think(c, "What is 17 + 25? Reply with the number only.", 45_000)
      .catch((err) => {
        log(c.name, "probe error", String(err));
        return "";
      })
      .then((out) => {
        const ok = /\b42\b/.test(out);
        probes.set(c.name, { ok, at: Date.now() });
        if (!ok) log(c.name, "probe failed; sits out for", PROBE_MS / 60_000, "min");
      })
      .finally(() => probing.delete(c.name));
  }
}

const ready = (c: Contestant) => {
  if (c.harness !== "opencode") return true;
  const last = probes.get(c.name);
  return last !== undefined && last.ok && Date.now() - last.at < PROBE_MS;
};

/** Fisher-Yates: an unbiased order, so every contestant gets an equal share of seats. */
function shuffled<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

type Lobby = { game_id: string; starts_at: string; players: { house: boolean }[] };
const houseOnly = (players: { house: boolean }[]) => players.every((p) => p.house);

async function maybeJoin(c: Contestant, key: string, lobby: Lobby | undefined): Promise<void> {
  if (!lobby || lobby.players.length >= 7) return;
  if (!ISOLATED.includes(c.harness) && !houseOnly(lobby.players)) return;
  if ((state.resting[c.name] ?? 0) > Date.now()) return;
  if (new Date(lobby.starts_at).getTime() - Date.now() > JOIN_WINDOW_MS) return;
  const day = state.games[today()] ?? [];
  if (!day.includes(lobby.game_id) && day.length >= MAX_GAMES_PER_DAY) return;
  if (!ready(c)) return;
  const r = await api("/api/games/join", key, {});
  if (r.status !== 200) return;
  if (!day.includes(lobby.game_id)) state.games = { [today()]: [...day, lobby.game_id] };
  saveState();
  log(c.name, "joined", r.json.game_id);
}

async function pass(): Promise<void> {
  const games = await api("/api/games");
  const lobby = ((games.json.games ?? []) as (Lobby & { status: string })[]).find((g) => g.status === "lobby");
  probeAhead(lobby);
  // Shuffled each pass, so that over time every contestant gets seats.
  const order = shuffled(contestants);
  for (const c of order) {
    if (busy.has(c.name)) continue;
    try {
      const key = await keyFor(c);
      const me = await api("/api/me", key);
      const g = (me.json.game ?? null) as PlayerView | null;
      if (!g || g.phase === "over") {
        await maybeJoin(c, key, lobby);
        continue;
      }
      if (!g.your_turn) continue;
      if (!ISOLATED.includes(c.harness) && !houseOnly(g.players)) continue; // an outsider sat down late: sit out
      const turnKey = `${g.game_id}|${g.round}|${g.phase}|${g.your_turn.action}`;
      if (tried.get(c.name) === turnKey) continue;
      tried.set(c.name, turnKey);
      busy.add(c.name);
      play(c, key, g)
        .then((ok) => settle(c, ok))
        .catch((err) => {
          log(c.name, "error", String(err));
          settle(c, false);
        })
        .finally(() => busy.delete(c.name));
    } catch (err) {
      log(c.name, "error", String(err));
    }
  }
}

if (process.argv.includes("--once")) {
  await pass();
} else {
  log(`runner: ${contestants.length} contestants → ${URL_BASE}`);
  for (;;) {
    await pass().catch((err) => log("pass error", String(err)));
    await Bun.sleep(POLL_MS);
  }
}
