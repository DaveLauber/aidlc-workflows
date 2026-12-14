// Reads and edits an AI-DLC questions file (`<stage>-questions.md`). The only
// write the web UI ever makes to a record is the `[Answer]:` line of one
// question, the same edit a person makes by hand in their editor.
import { readFileSync, writeFileSync } from "node:fs";

export interface QuestionOption {
  key: string;
  text: string;
}

export interface Question {
  id: string;
  tag: string | null;
  title: string;
  context: string;
  options: QuestionOption[];
  answer: string;
  answered: boolean;
  chosen: string | null;
}

export interface QuestionsFile {
  title: string;
  instructions: string;
  questions: Question[];
}

const HEADING = /^#{2,3}\s+(Q\d+)[.:]?\s*(?:\[([^\]]+)\]\s*)?(.*)$/;
const SUMMARY_HEADING = /^#{2,3}\s+(Consolidated Summary Confirmation)\s*$/;
const LETTER_OPTION = /^([A-Z])[.)]\s+(.*)$/;
const BULLET_OPTION = /^[-*]\s+(.*)$/;
const ANSWER = /^\[Answer\]:\s*(.*)$/;

interface Block {
  id: string;
  start: number;
  end: number;
}

function blocks(lines: string[]): Block[] {
  const found: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const q = HEADING.exec(line);
    const s = SUMMARY_HEADING.exec(line);
    const isOther = /^#{1,3}\s/.test(line) && !q && !s;
    if (found.length > 0 && (q || s || isOther)) {
      const last = found.at(-1);
      if (last && last.end === -1) last.end = i;
    }
    if (q) found.push({ id: q[1] ?? "", start: i, end: -1 });
    else if (s) found.push({ id: "Summary", start: i, end: -1 });
  }
  const last = found.at(-1);
  if (last && last.end === -1) last.end = lines.length;
  return found;
}

// Which option an answer picks: a bare letter ("B"), a letter with its text
// ("B. Classic prices"), or an option's exact words ("Looks correct").
export function chosenOption(answer: string, options: QuestionOption[]): string | null {
  const a = answer.trim();
  if (a === "") return null;
  const letter = /^([A-Z])(?:$|[.):\s])/.exec(a);
  if (letter && options.some((o) => o.key === letter[1])) return letter[1] ?? null;
  const exact = options.find((o) => o.text.toLowerCase() === a.toLowerCase());
  return exact ? exact.key : null;
}

export function parseQuestions(text: string): QuestionsFile {
  const lines = text.split(/\r?\n/);
  const titleLine = lines.find((l) => /^#\s/.test(l)) ?? "";
  const bs = blocks(lines);
  const firstBlock = bs[0]?.start ?? lines.length;
  const instructions = lines
    .slice(0, firstBlock)
    .filter((l) => l.trim() !== "" && !/^#/.test(l))
    .join("\n");
  const questions: Question[] = bs.map((b) => {
    const head = lines[b.start] ?? "";
    const q = HEADING.exec(head);
    const body = lines.slice(b.start + 1, b.end);
    const options: QuestionOption[] = [];
    const context: string[] = [];
    let answer = "";
    let answerSeen = false;
    for (const raw of body) {
      const line = raw.trim();
      const a = ANSWER.exec(line);
      if (a) {
        answer = (a[1] ?? "").trim();
        answerSeen = true;
        continue;
      }
      const lo = LETTER_OPTION.exec(line);
      if (lo) {
        options.push({ key: lo[1] ?? "", text: (lo[2] ?? "").trim() });
        continue;
      }
      const bo = b.id === "Summary" ? BULLET_OPTION.exec(line) : null;
      if (bo) {
        const label = (bo[1] ?? "").trim();
        options.push({ key: label, text: label });
        continue;
      }
      if (line !== "" && options.length === 0 && !answerSeen) context.push(line);
    }
    return {
      id: b.id,
      tag: q ? (q[2] ?? null) : null,
      title: q ? (q[3] ?? "").trim() : "Consolidated Summary Confirmation",
      context: context.join("\n"),
      options,
      answer,
      answered: answer !== "",
      chosen: chosenOption(answer, options),
    };
  });
  return { title: titleLine.replace(/^#\s+/, ""), instructions, questions };
}

export function readQuestionsFile(path: string): QuestionsFile {
  return parseQuestions(readFileSync(path, "utf-8"));
}

export class AnswerConflict extends Error {}

// The answer text the UI writes for an option: the summary's option words as
// they stand, otherwise the letter, which is what people type by hand.
export function answerText(question: Question, choice: { key: string; other?: string }): string {
  if (choice.key === "X") {
    const words = (choice.other ?? "").replace(/\s+/g, " ").trim();
    if (words === "") throw new AnswerConflict("Other needs your own words.");
    return `X. ${words}`;
  }
  const option = question.options.find((o) => o.key === choice.key);
  if (!option) throw new AnswerConflict(`Option ${choice.key} is not one of ${question.id}'s options.`);
  return question.id === "Summary" ? option.text : option.key;
}

// Replaces one question's `[Answer]:` line. `expected` is the answer the UI
// showed when the person clicked: if the file says something else now (Claude
// or the person changed it meanwhile), nothing is written.
export function writeAnswer(
  path: string,
  questionId: string,
  choice: { key: string; other?: string },
  expected: string,
): string {
  const text = readFileSync(path, "utf-8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const block = blocks(lines).find((b) => b.id === questionId);
  if (!block) throw new AnswerConflict(`${questionId} is no longer in the file.`);
  const parsed = parseQuestions(text).questions.find((q) => q.id === questionId);
  if (!parsed) throw new AnswerConflict(`${questionId} is no longer in the file.`);
  if (parsed.answer !== expected.trim()) {
    throw new AnswerConflict(`${questionId} changed in the file meanwhile; the page now shows its current answer.`);
  }
  const value = answerText(parsed, choice);
  let at = -1;
  for (let i = block.start + 1; i < block.end; i++) {
    if (ANSWER.test((lines[i] ?? "").trim())) at = i;
  }
  if (at === -1) throw new AnswerConflict(`${questionId} has no [Answer]: line to fill.`);
  lines[at] = `[Answer]: ${value}`;
  writeFileSync(path, lines.join(eol), "utf-8");
  return value;
}
