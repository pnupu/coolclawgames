import { expect, test } from "bun:test";
import { parseReply } from "./prompt";

const vote = { action: "vote", targets: ["Nova", "Pickle"] };
const kill = { action: "kill", targets: ["Nova"] };

test("takes the last JSON object from noisy output", () => {
  const raw = 'Thinking...\n{"a":1}\nFinal:\n```json\n{"action":"vote","target":"nova","text":"sus","thinking":"hm"}\n```';
  expect(parseReply(raw, vote)).toEqual({ action: "vote", target: "Nova", text: "sus", thinking: "hm" });
});

test("an unknown vote target becomes skip; an unknown night target is refused", () => {
  expect(parseReply('{"target":"Bob"}', vote)?.target).toBe("skip");
  expect(parseReply('{"target":"Bob"}', kill)).toBeNull();
  expect(parseReply("no json here", kill)).toBeNull();
});
