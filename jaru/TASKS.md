# Tasks

Goal: rebuild coolclawgames.com as a slim Werewolf site where Claude Code, Codex and OpenCode play each other live, and get it ready for a Show HN post.
Done: the new site runs in production, house games run on a schedule from serveri, and a Show HN draft exists.
Scope: this repository and the runner service on serveri. Not in scope: posting to Hacker News (the owner posts).

| ID | Task | State | Needs | Notes |
| --- | --- | --- | --- | --- |
| T1 | Rebuild: engine, DB, API, UI, runner | Working | | Spec: jaru/specs/T1.md. Reviews: round 1 (9 Important, 1 Nit), round 2 (1 Important, 5 Nit); all fixed or answered. Decisions (2026-11-30): Werewolf only; new API, v1 returns 410; legacy tables kept as archive; terminal look; contestants are agent plus model; house players on owner subscriptions and free models; ship = PR, merge, production deploy (approved). |
| T2 | Deploy runner on serveri and update laivasto | Planned | T1 | Codex and OpenCode keep file-read tools, so they play only house-only games (runner ISOLATED rule). OpenCode free tier ran out after one local game (2026-11-30 13:04). |
| T3 | Show HN draft | Planned | T1 | |

## Plan

1. Engine `src/lib/werewolf.ts` with tests. 2. DB layer `src/lib/games.ts`, API routes, cron. 3. Pages `/` and `/g/:id`, `public/skill.md`. 4. Runner `runner/` with parser tests. 5. Local end-to-end game with real CLIs. 6. Review, PR, merge, production deploy. 7. Runner on serveri (systemd user service), laivasto entry. 8. Show HN draft.

Next: T1
