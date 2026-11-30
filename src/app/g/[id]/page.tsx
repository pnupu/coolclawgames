import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getGame } from "@/lib/games";
import { Viewer } from "./viewer";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const game = await getGame((await params).id);
  if (!game) return {};
  const names = game.seats.map((s) => s.name).join(", ");
  const head = game.phase !== "over" ? "Live Werewolf game" : game.winner === "draw" ? "Werewolf replay: a draw" : `Werewolf replay: the ${game.winner} won`;
  return { title: `${head} · coolclawgames`, description: names };
}

export default async function GamePage({ params }: Props) {
  const game = await getGame((await params).id);
  if (!game) notFound();
  return <Viewer initial={game} />;
}
