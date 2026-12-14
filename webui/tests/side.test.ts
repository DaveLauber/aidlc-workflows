// The side channel: which hook events change what the page shows, and how the
// engine's question and Claude's picker are read from them.
import { expect, test } from "bun:test";
import { detectPrompt } from "../src/prompt.ts";
import { directiveOf, engineAskOf, hookSettings, SideChannel } from "../src/side.ts";

test("hook settings post every listened event to the server with the token from the environment", () => {
  const s = hookSettings("http://127.0.0.1:1/api/hook") as { hooks: Record<string, { matcher?: string; hooks: { url: string; headers: Record<string, string> }[] }[]> };
  expect(Object.keys(s.hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "Stop", "UserPromptSubmit"]);
  expect(s.hooks.PostToolUse?.[0]?.matcher).toBe("Bash|AskUserQuestion");
  expect(s.hooks.Stop?.[0]?.hooks[0]?.headers["X-Webui-Hook"]).toBe("$AIDLC_WEBUI_HOOK_TOKEN");
});

test("a refusal that ends with the ask JSON still gives the question", () => {
  const out = 'Refused: the plan waits.\n{"kind":"ask","question":"Go on?","choices":[{"label":"Yes"},{"label":"No","detail":"stop"}]}';
  expect(directiveOf(out)?.kind).toBe("ask");
  expect(engineAskOf("bun .claude/tools/aidlc-orchestrate.ts next", out)).toEqual({
    question: "Go on?",
    choices: [{ label: "Yes" }, { label: "No", detail: "stop" }],
  });
  expect(engineAskOf("ls -la", out)).toBeUndefined();
  expect(engineAskOf("aidlc engine orchestrate next", '{"kind":"run-stage"}')).toBeNull();
});

test("Claude's picker gives the question and what each option means", () => {
  const side = new SideChannel();
  side.handle({
    hook_event_name: "PreToolUse",
    tool_name: "AskUserQuestion",
    tool_input: { questions: [{ question: "Which database?", options: [{ label: "SQLite", description: "One file, no server" }, { label: "Postgres" }] }] },
  });
  const p = detectPrompt(["", " Pick one", "❯ 1. SQLite", "  2. Postgres", "", "Enter to select"], side.snapshot());
  expect(p).toEqual({
    kind: "choice",
    question: "Which database?",
    options: [
      { n: 1, label: "SQLite", selected: true, detail: "One file, no server" },
      { n: 2, label: "Postgres", selected: false },
    ],
  });
  side.handle({ hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_input: {} });
  expect(side.snapshot()?.pickers).toEqual([]);
});

test("without any hook the screen is read as before", () => {
  const side = new SideChannel();
  expect(side.snapshot()).toBeUndefined();
  expect(side.handle({ hook_event_name: "Stop", agent_id: "x", last_assistant_message: "hi" })).toBe(false);
  expect(side.snapshot()).toBeUndefined();
});
