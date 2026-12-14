// Checks which Claude Code prompt is read from a terminal screen.
import { expect, test } from "bun:test";
import { aboutOf, chatQuestions, detectPrompt, optionsOf, scrolledBack } from "../src/prompt.ts";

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
  expect(p).toMatchObject({ kind: "input", asksDone: false });
});

test("the input box after a 'tell me done' turn asks for done", () => {
  const p = detectPrompt(["● Answer the questions in the file, then tell me done and I will continue.", "", "> ", "  ? for shortcuts"]);
  expect(p).toMatchObject({ kind: "input", asksDone: true });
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
  expect(p).toMatchObject({ kind: "input", asksDone: false });
});

test("a summary confirmation asked in chat, and what the reply talks about", () => {
  const p = detectPrompt([
    "● R-08 is resolved in ideation/intent-capture/stakeholder-map.md, row 1.",
    "──────────────────────────────────────────",
    "❯ done",
    "──────────────────────────────────────────",
    "",
    "● I still need one of two words from you. The user-stories summary confirmation is still blank in",
    "  inception/user-stories/user-stories-questions.md. Q4 and US9.1 are settled. Reply with one of these:",
    "  - Looks correct: I record it and the workflow moves to the next stage.",
    "  - Request changes: tell me what to change.",
    "",
    "✻ Sautéed for 4s · done 6:30 PM",
    "",
    "──────────────────────────────────────────",
    "❯ Looks correct",
    "──────────────────────────────────────────",
  ]);
  expect(p).toMatchObject({ kind: "input", asksSummary: true });
  if (p.kind === "input") {
    expect(p.about.refs).toEqual(["Q4", "US9.1"]);
    expect(p.about.words).toContain("user-stories");
    expect(p.about.refs).not.toContain("R-08");
  }
});

test("numbered questions asked only in chat become question cards with their choices", () => {
  const qs = chatQuestions(
    [
      "  The reviewer also raised two new Majors.",
      "",
      "  Please answer these, and I'll make the edits and run the review again:",
      "",
      "  1. R-04: what group size should the intent state, 2 to 6 (Q3) or 2 to 10 (Q10), or should the 2-to-6 group be an",
      "     open question?",
      '  2. R-05: remove the "Influencers on scope" row, or keep it as an assumption for you to confirm?',
      '  3. Q1 B: should "board game fans who want an online version of a game they love" be dropped, or recorded as a deferred audience?',
    ].join("\n"),
  );
  expect(qs.map((q) => q.ref)).toEqual(["R-04", "R-05", "Q1 B"]);
  expect(qs[0]?.text.endsWith("open question?")).toBe(true);
  expect(qs[0]?.options).toEqual(["2 to 6 (Q3)", "2 to 10 (Q10)", "Should the 2-to-6 group be an open question"]);
  expect(qs[1]?.options).toEqual(['Remove the "Influencers on scope" row', "Keep it as an assumption for you to confirm"]);
  expect(qs[2]?.options).toEqual(['Should "board game fans who want an online version of a game they love" be dropped', "Recorded as a deferred audience"]);
});

test("a numbered list with no question is not a set of questions", () => {
  expect(chatQuestions("  1. Wrote the stories\n  2. Ran the review")).toEqual([]);
});

test("a yes-or-no question in chat gets Yes and No", () => {
  const qs = chatQuestions("  1. N-02: OK to rewrite the Problem bullet as above and re-confirm the summary?");
  expect(qs[0]).toMatchObject({ ref: "N-02", options: ["Yes", "No"] });
});

test("a reply that ends with one plain question offers it, with Yes and No", () => {
  const qs = chatQuestions(
    [
      "● R-06 is closed. The reviewer's re-check found that the success line matches your Q5 answer.",
      "",
      "  The engine's last recorded review round is still NOT-READY. The engine can move on to the approval step now. Shall I take the stage to",
      "  approval?",
      "",
      '● Agent "Re-check R-06 on intent capture" finished · 9s',
    ].join("\n"),
  );
  expect(qs).toEqual([{ n: 0, ref: "", text: "Shall I take the stage to approval?", options: ["Yes", "No"] }]);
  expect(aboutOf("R-06 is closed. N-01 was resolved.").closed).toEqual(["R-06", "N-01"]);
});

test("a reply with no question offers none", () => {
  expect(chatQuestions("● Done. The stories are written.")).toEqual([]);
});

test("'Reply \"A. …\" or \"B. …\"' offers exactly the quoted replies", () => {
  const qs = chatQuestions(
    [
      "  Open questions, no longer assumptions",
      "  - The stall limit is not yet set (Q5).",
      "",
      "  The only change from before is that these are now open questions instead of assumptions.",
      "",
      '  Reply "A. Accept assumptions" to accept this list, or "B. Convert to follow-up questions" if any item should go back for a decision.',
    ].join("\n"),
  );
  expect(qs[0]?.options).toEqual(["A. Accept assumptions", "B. Convert to follow-up questions"]);
});

test("Claude Code's scrolled-back view is recognised", () => {
  expect(scrolledBack(["  1. R-04: old question?", " Jump to bottom (ctrl+end) ↓"])).toBe(true);
  expect(scrolledBack(["❯ "])).toBe(false);
});

test("'Reply A or B' with the options listed above offers A and B with what each means", () => {
  const reply = [
    "● Please confirm the choice for Q6:",
    "  - A (recommended): keep US5.1 as a deferred story.",
    "  - **B:** remove US5.1 from version one.",
    "",
    "  Reply A or B to confirm, and I'll record it.",
  ].join("\n");
  expect(chatQuestions(reply)).toEqual([
    { n: 0, ref: "", text: "Please confirm the choice for Q6", options: ["A", "B"], details: ["keep US5.1 as a deferred story.", "remove US5.1 from version one."] },
  ]);
});

test("the asking words stay with the question, not the first choice", () => {
  expect(optionsOf("Should I run one more review before you approve, or approve now?")).toEqual(["Run one more review", "Approve now"]);
  expect(optionsOf("Do you want me to keep Q3, or change it to 2 to 6?")).toEqual(["Keep Q3", "Change it to 2 to 6"]);
});

test("'Reply with …' asks in words, so it gets an answer box", () => {
  expect(chatQuestions("● Still waiting on your two deploy choices for U1. Reply with where the pipeline runs and how the server starts, and I'll continue.")).toEqual([
    { n: 0, ref: "", text: "Reply with where the pipeline runs and how the server starts, and I'll continue.", options: [] },
  ]);
});
