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

out("Fake Claude Code (test stand-in)");
out("● Requirements Analysis has 2 questions. Answer them in the questions file, then tell me done and I will continue.");
for (;;) {
  inputBox();
  const said = (await read()).trim();
  out(`> ${said}`);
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
