// Checks which Claude Code prompt is read from a terminal screen.
import { expect, test } from "bun:test";
import { detectPrompt } from "../src/prompt.ts";

test("a numbered picker with a marked option is a choice", () => {
  const p = detectPrompt([
    "● Reading your answers…",
    "",
    " Does this all look correct?",
    "❯ 1. Looks correct",
    "     Continue to the review",
    "  2. Request changes",
    "",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ]);
  expect(p).toEqual({
    kind: "choice",
    question: "Does this all look correct?",
    options: [
      { n: 1, label: "Looks correct", selected: true },
      { n: 2, label: "Request changes", selected: false },
    ],
  });
});

test("a permission prompt inside a box is a choice", () => {
  const p = detectPrompt([
    "╭──────────────────────────────────────╮",
    "│ Do you want to proceed?              │",
    "│ ❯ 1. Yes                             │",
    "│   2. No, and tell Claude what to do  │",
    "╰──────────────────────────────────────╯",
  ]);
  expect(p.kind).toBe("choice");
  if (p.kind === "choice") {
    expect(p.question).toBe("Do you want to proceed?");
    expect(p.options.map((o) => o.label)).toEqual(["Yes", "No, and tell Claude what to do"]);
  }
});

test("a plain numbered list in a message is not a choice", () => {
  const p = detectPrompt(["● Next steps:", "  1. Write the stories", "  2. Review them", "", "> ", "  ? for shortcuts"]);
  expect(p).toEqual({ kind: "input", asksDone: false });
});

test("the input box after a 'tell me done' turn asks for done", () => {
  const p = detectPrompt(["● Answer the questions in the file, then tell me done and I will continue.", "", "> ", "  ? for shortcuts"]);
  expect(p).toEqual({ kind: "input", asksDone: true });
});

test("a working session is busy", () => {
  expect(detectPrompt(["✻ Thinking… (12s · esc to interrupt)", "", "> "]).kind).toBe("busy");
});

test("an empty screen shows nothing", () => {
  expect(detectPrompt(["", ""]).kind).toBe("none");
});

test("the newer input box between two rules, with a suggested reply, is input", () => {
  const p = detectPrompt([
    "  The User Stories summary is still open. Reply with your choice for question 4.",
    "",
    "✻ Baked for 7s · done 6:03 PM",
    "",
    "──────────────────────────────────────────",
    "❯ Choose B for question 4",
    "──────────────────────────────────────────",
  ]);
  expect(p).toEqual({ kind: "input", asksDone: false });
});
