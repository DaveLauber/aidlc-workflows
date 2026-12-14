// Checks the questions-file reader and the one write the web UI makes.
import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnswerConflict, chosenOption, parseQuestions, writeAnswer } from "../src/questions.ts";

const FILE = "aidlc/spaces/default/intents/260101-todo-app/inception/requirements-analysis/requirements-analysis-questions.md";
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "webui-q-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), dir, { recursive: true });
  return join(dir, FILE);
};

describe("parseQuestions", () => {
  test("reads questions, options, answers and the summary confirmation", () => {
    const qf = parseQuestions(readFileSync(fixture(), "utf-8"));
    expect(qf.questions.map((q) => q.id)).toEqual(["Q1", "Q2", "Summary"]);
    const q2 = qf.questions[1];
    expect(q2?.tag).toBe("screens");
    expect(q2?.context).toBe("Finished items can stay visible or move away.");
    expect(q2?.options.map((o) => o.key)).toEqual(["A", "B", "X"]);
    expect(q2?.answered).toBe(false);
    expect(qf.questions[2]?.options.map((o) => o.text)).toEqual(["Looks correct", "Request changes"]);
  });

  test("an answer picks an option by letter, letter with words, or exact words", () => {
    const opts = [
      { key: "A", text: "Yes" },
      { key: "B", text: "No" },
    ];
    expect(chosenOption("B", opts)).toBe("B");
    expect(chosenOption("A. Yes", opts)).toBe("A");
    expect(chosenOption("no", opts)).toBe("B");
    expect(chosenOption("Something else", opts)).toBeNull();
    expect(chosenOption("", opts)).toBeNull();
  });
});

describe("writeAnswer", () => {
  test("fills only the chosen question's [Answer]: line", () => {
    const path = fixture();
    const before = readFileSync(path, "utf-8");
    expect(writeAnswer(path, "Q2", { key: "B" }, "")).toBe("B");
    const after = readFileSync(path, "utf-8");
    const q = parseQuestions(after).questions;
    expect(q[1]?.answer).toBe("B");
    expect(q[0]?.answer).toBe("");
    const a = after.split("\n");
    const b = before.split("\n");
    expect(a.length).toBe(b.length);
    expect(a.filter((line, i) => line !== b[i])).toEqual(["[Answer]: B"]);
  });

  test("writes Other with the person's words and the summary with its option words", () => {
    const path = fixture();
    writeAnswer(path, "Q1", { key: "X", other: "Parents only\nplease" }, "");
    writeAnswer(path, "Summary", { key: "Looks correct" }, "");
    const q = parseQuestions(readFileSync(path, "utf-8")).questions;
    expect(q[0]?.answer).toBe("X. Parents only please");
    expect(q[2]?.answer).toBe("Looks correct");
  });

  test("refuses when the file changed since the page showed it", () => {
    const path = fixture();
    writeAnswer(path, "Q1", { key: "A" }, "");
    expect(() => writeAnswer(path, "Q1", { key: "B" }, "")).toThrow(AnswerConflict);
    expect(parseQuestions(readFileSync(path, "utf-8")).questions[0]?.answer).toBe("A");
  });

  test("refuses an option the question does not have", () => {
    expect(() => writeAnswer(fixture(), "Q1", { key: "D" }, "")).toThrow(AnswerConflict);
    expect(() => writeAnswer(fixture(), "Q9", { key: "A" }, "")).toThrow(AnswerConflict);
  });
});
