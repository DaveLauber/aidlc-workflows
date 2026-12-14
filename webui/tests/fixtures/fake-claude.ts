// Stands in for `claude` in tests and demos: prints the prompts the web UI
// reacts to (a "tell me done" turn, numbered pickers) and reads the replies.
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, terminal: false });
const lines = rl[Symbol.asyncIterator]();
const read = async () => String((await lines.next()).value ?? "");
const out = (s: string) => process.stdout.write(`${s}\r\n`);
const inputBox = () => {
  out("");
  out("> ");
  out("  ? for shortcuts");
};
async function picker(question: string, options: string[]): Promise<string> {
  out("");
  out(` ${question}`);
  options.forEach((o, i) => {
    out(`${i === 0 ? "❯" : " "} ${i + 1}. ${o}`);
  });
  out("");
  out("Enter to select · ↑/↓ to navigate · Esc to cancel");
  const reply = await read();
  const down = reply.split("\x1b[B").length - 1;
  const up = reply.split("\x1b[A").length - 1;
  const pick = options[Math.max(0, Math.min(options.length - 1, down - up))] ?? "";
  out(`  ⎿ ${pick}`);
  return pick;
}

// With `--settings` from the web UI, post hook events the way Claude Code does.
const at = process.argv.indexOf("--settings");
const settings = at > 0 ? JSON.parse(process.argv[at + 1] ?? "{}") : {};
const hookUrl: string | undefined = settings.hooks?.Stop?.[0]?.hooks?.[0]?.url;
async function hook(event: Record<string, unknown>): Promise<void> {
  if (!hookUrl) return;
  await fetch(hookUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-webui-hook": process.env.AIDLC_WEBUI_HOOK_TOKEN ?? "" },
    body: JSON.stringify({ session_id: "fake", ...event }),
  }).catch(() => {});
}

out("Fake Claude Code (test stand-in)");
out("● Requirements Analysis has 2 questions. Answer them in the questions file, then tell me done and I will continue.");
for (;;) {
  inputBox();
  const said = (await read()).trim();
  out(`> ${said}`);
  await hook({ hook_event_name: "UserPromptSubmit", prompt: said });
  if (said === "engine") {
    // The engine asks; the screen shows only part of Claude's reply.
    const ask = {
      kind: "ask",
      ask_type: "stage-redo",
      question: "Redo Intent Capture with your change?",
      question_id: "q-7",
      choices: [{ label: "Keep the change and carry on", detail: "Nothing is redone" }, { label: "Redo Intent Capture" }],
    };
    await hook({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "aidlc engine orchestrate next" },
      tool_response: { stdout: JSON.stringify(ask, null, 2), stderr: "", interrupted: false },
    });
    // A subagent's command is not the conversation's.
    await hook({ hook_event_name: "PostToolUse", agent_id: "a1", tool_name: "Bash", tool_input: { command: "aidlc engine orchestrate next" }, tool_response: { stdout: '{"kind":"done"}' } });
    out("● (older text on screen) Shall I delete everything?");
    await hook({ hook_event_name: "Stop", last_assistant_message: "Your change touches US3. Redo Intent Capture with your change?\n\n1. Keep the change and carry on\n2. Redo Intent Capture" });
    continue;
  }
  if (said.toLowerCase() !== "done") {
    out(`● Noted: ${said}`);
    continue;
  }
  out("● Reading your answers…");
  const s = await picker("Does this all look correct?", ["Looks correct", "Request changes"]);
  if (s === "Request changes") {
    out("● What should change?");
    inputBox();
    const change = (await read()).trim();
    out(`> ${change}`);
    out(`● Got your change request: ${change}`);
    continue;
  }
  const g = await picker("Approve Requirements Analysis and continue?", ["Approve", "Request changes"]);
  out(`● ${g === "Approve" ? "Approved. Moving on to User Stories." : "Tell me what to change."}`);
}
