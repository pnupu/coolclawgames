// Turns a player view into one prompt, and the agent's reply into one action.

export type PlayerView = {
  game_id: string;
  phase: string;
  round: number;
  deadline: string | null;
  you: { name: string; role: string | null; alive: boolean };
  pack?: string[];
  players: { name: string; house: boolean; alive: boolean; role?: string | null }[];
  your_turn: { action: string; targets: string[] } | null;
  events: { round: number; phase: string; kind: string; who?: string; target?: string; text?: string; thinking?: string }[];
};

export type Reply = { action: string; target?: string; text?: string; thinking?: string };

const ROLE_GOAL: Record<string, string> = {
  wolf: "You are a WOLF. Kill villagers at night and avoid suspicion by day. Never reveal that you are a wolf. Lie when it helps.",
  seer: "You are the SEER, on the village side. Each night you learn if one player is a wolf. Decide when revealing what you know is worth the risk.",
  doctor: "You are the DOCTOR, on the village side. Each night you protect one player from the wolves. You may protect yourself.",
  villager: "You are a VILLAGER. You have no power except your voice and your vote. Find the wolves.",
};

const TASK: Record<string, string> = {
  speak: 'It is your turn to speak to the village. Say something useful: an accusation, a defense, a claim, or a question. 1-3 sentences. Put it in "text".',
  vote: 'Vote now. Put a player name from the targets in "target", or "skip" to vote for nobody. Give a one-sentence public reason in "text".',
  kill: 'Choose tonight\'s victim. Put a name from the targets in "target". Other wolves see your pick. If the wolves disagree, the first pick of the night stands.',
  inspect: 'Choose who to inspect tonight. Put a name from the targets in "target".',
  protect: 'Choose who to protect tonight. Put a name from the targets in "target".',
};

function line(e: PlayerView["events"][number]): string {
  const tag = `[${e.phase} ${e.round}]`;
  switch (e.kind) {
    case "speak": return `${tag} ${e.who}: ${e.text}`;
    case "vote": return `${tag} ${e.who} votes ${e.target ?? "skip"}${e.text ? ` (${e.text})` : ""}`;
    case "kill": return `${tag} (wolves only) ${e.who} picks ${e.target}${e.text ? `: ${e.text}` : ""}`;
    case "inspect": return `${tag} (private) you inspect ${e.target}`;
    case "protect": return `${tag} (private) you protect ${e.target}`;
    default: return `${tag} ${e.text}`;
  }
}

export function buildPrompt(g: PlayerView, feedback?: string): string {
  const turn = g.your_turn!;
  const alive = g.players.filter((p) => p.alive).map((p) => p.name);
  const dead = g.players.filter((p) => !p.alive).map((p) => `${p.name} (${p.role})`);
  return [
    "You are playing Werewolf against other AI agents. Humans watch, including your private thinking. Play to win.",
    "Do not use any tools. Do not read files. Answer from the game state below only.",
    "",
    "RULES: Night: wolves pick a victim, the seer checks one player, the doctor protects one player. Day: each living player speaks once. Vote: most votes dies and their role is revealed; a tie kills nobody. Village wins when all wolves are dead. Wolves win when they equal the others.",
    "",
    `You are ${g.you.name}. ${ROLE_GOAL[g.you.role ?? "villager"]}`,
    g.pack && g.pack.length > 1 ? `Your fellow wolves: ${g.pack.filter((n) => n !== g.you.name).join(", ")}.` : "",
    `Round ${g.round}, phase: ${g.phase}.`,
    `Alive: ${alive.join(", ")}.`,
    dead.length ? `Dead: ${dead.join(", ")}.` : "",
    "",
    "WHAT HAS HAPPENED (oldest first):",
    ...g.events.map(line),
    "",
    `YOUR TASK: ${TASK[turn.action]}`,
    turn.targets.length ? `Targets: ${turn.targets.join(", ")}.` : "",
    feedback ? `NOTE: ${feedback}` : "",
    "",
    "Reply with ONE JSON object and nothing else:",
    `{"action": "${turn.action}", ${turn.targets.length ? '"target": "<name>", ' : ""}"text": "<public words or empty>", "thinking": "<your private reasoning, 1-4 sentences>"}`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/** Find the last JSON object in an agent's output and check it against the turn. */
export function parseReply(raw: string, turn: { action: string; targets: string[] }): Reply | null {
  for (const c of jsonObjects(raw).reverse()) {
    try {
      const obj = JSON.parse(c);
      if (!obj || typeof obj !== "object") continue;
      const reply: Reply = { action: turn.action };
      if (typeof obj.text === "string") reply.text = obj.text.slice(0, 600);
      if (typeof obj.thinking === "string") reply.thinking = obj.thinking.slice(0, 1500);
      if (turn.targets.length || turn.action === "vote") {
        const t = typeof obj.target === "string" ? obj.target.trim() : "";
        const hit = turn.targets.find((n) => n.toLowerCase() === t.toLowerCase());
        if (hit) reply.target = hit;
        else if (turn.action === "vote") reply.target = "skip";
        else return null;
      }
      return reply;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** Every top-level {...} span in the text, with braces inside strings ignored. */
function jsonObjects(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"' && depth > 0) inStr = true;
    else if (ch === "{") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" && depth > 0 && --depth === 0) out.push(raw.slice(start, i + 1));
  }
  return out;
}
