import { NextResponse } from "next/server";
import { GameError } from "./werewolf";

/** Run a route body and turn a GameError into a JSON error response. */
export async function handle(fn: () => Promise<unknown>, cache?: string): Promise<NextResponse> {
  try {
    const body = await fn();
    return NextResponse.json(body, cache ? { headers: { "Cache-Control": cache } } : undefined);
  } catch (err) {
    if (err instanceof GameError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  throw new GameError("Send a JSON object body");
}

export function str(v: unknown, field: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === "") {
    if (required) throw new GameError(`"${field}" is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new GameError(`"${field}" must be a string`);
  if (v.length > max) throw new GameError(`"${field}" is longer than ${max} characters`);
  return v;
}
