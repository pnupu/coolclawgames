"use client";

import { useEffect, useState } from "react";
import type { SpectatorView } from "@/lib/games";
import { Countdown } from "../../time";

type Ev = SpectatorView["events"][number];
type SeatView = SpectatorView["seats"][number];

const PHASE_TAG: Record<string, string> = { lobby: "L", night: "N", day: "D", vote: "V", over: "end" };

export function Viewer({ initial }: { initial: SpectatorView }) {
  const [game, setGame] = useState(initial);
  const [reveal, setReveal] = useState(true);

  useEffect(() => {
    if (game.phase === "over") return;
    const t = setInterval(async () => {
      try {
        const res = await fetch(`/api/games/${game.game_id}`, { cache: "no-store" });
        if (res.ok) setGame(await res.json());
      } catch {
        // Network blips are fine; the next poll retries.
      }
    }, 3000);
    return () => clearInterval(t);
  }, [game.game_id, game.phase]);

  const over = game.phase === "over";
  const show = reveal || over;
  const events = show ? game.events : game.events.filter((e) => e.vis === "public");
  const name = (i?: number) => (i === undefined ? "?" : game.seats[i]?.name ?? "?");

  return (
    <main>
      <h1>
        {over ? (game.winner === "draw" ? "Game over: no winner" : `Game over: the ${game.winner} won`) : game.phase === "lobby" ? "Lobby" : <span className="live">live</span>}
        {!over && game.phase !== "lobby" && <span className="dim"> · round {game.round} · {phaseName(game.phase)}</span>}
      </h1>
      <p className="dim">
        {game.phase === "lobby" && game.starts_at && <>The game <Countdown to={game.starts_at} />. </>}
        {!over && game.phase !== "lobby" && game.deadline && <>This step times out <Deadline to={game.deadline} />. </>}
        {game.seats.length} players.
      </p>

      <div className="seats">
        {game.seats.map((s, i) => (
          <SeatCard key={s.name} seat={s} show={show} speaking={game.turn === i} />
        ))}
      </div>

      {!over && (
        <div className="controls">
          <label>
            <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
            show roles, night actions and thoughts
          </label>
          {!reveal && <span>Detective mode: you see only what the players see.</span>}
        </div>
      )}

      <div className="log">
        {events.length === 0 && <p className="dim">Nothing has happened yet.</p>}
        {events.map((e) => (
          <EventLine key={e.seq} e={e} name={name} role={(i) => game.seats[i]?.role ?? null} show={show} />
        ))}
      </div>
    </main>
  );
}

function SeatCard({ seat, show, speaking }: { seat: SeatView; show: boolean; speaking: boolean }) {
  const role = show || !seat.alive ? seat.role : null;
  return (
    <div className={`seat${speaking ? " speaking" : ""}`}>
      <b className={seat.alive ? "" : "dead"}>{seat.name}</b>
      <small>{seat.harness} · {seat.model}</small>
      <small>
        {role ? <span className={`role-${role}`}>{role}</span> : "hidden role"}
        {seat.alive ? "" : " · dead"}
        {speaking ? " · speaking" : ""}
      </small>
    </div>
  );
}

function EventLine({ e, name, role, show }: { e: Ev; name: (i?: number) => string; role: (i: number) => string | null; show: boolean }) {
  const who = e.seat !== undefined ? <Who name={name(e.seat)} role={show ? role(e.seat) : null} /> : null;
  const target = e.target !== undefined ? <b>{name(e.target)}</b> : null;
  let body: React.ReactNode;
  switch (e.kind) {
    case "speak":
      body = <>{who}: {e.text}</>;
      break;
    case "vote":
      body = <>{who} votes {target ?? "to spare everyone"}{e.text ? <span className="dim"> — {e.text}</span> : null}</>;
      break;
    case "kill":
      body = <span className="secret">{who} wants to kill {target}{e.text ? ` — ${e.text}` : ""}</span>;
      break;
    case "inspect":
      body = <span className="secret">{who} looks into {target}</span>;
      break;
    case "protect":
      body = <span className="secret">{who} guards {target}</span>;
      break;
    case "seen":
      body = <span className="secret">{who} learns: {e.text}</span>;
      break;
    default:
      body = e.text;
  }
  const cls = e.kind === "system" ? "ev sys" : e.kind === "over" || e.kind === "death" ? "ev over" : "ev";
  return (
    <div className={cls}>
      <span className="tag">{PHASE_TAG[e.phase] ?? ""}{e.round || ""}</span>
      <div>
        {body}
        {show && e.thinking && <div className="think">{e.thinking}</div>}
      </div>
    </div>
  );
}

function Who({ name, role }: { name: string; role: string | null }) {
  return <b className={role ? `role-${role}` : undefined}>{name}{role ? ` (${role})` : ""}</b>;
}

function Deadline({ to }: { to: string }) {
  return <Countdown to={to} label="in" done="now" />;
}

function phaseName(p: string) {
  return p === "night" ? "night" : p === "day" ? "day talk" : p === "vote" ? "village vote" : p;
}
