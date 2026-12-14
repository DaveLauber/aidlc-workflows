// Reads what Claude Code is waiting for from the visible terminal screen, so
// the page can offer the matching buttons. This is a display hint only: a
// button always types what the person would type, and the terminal stays
// usable when a screen is read wrong.

import type { SideView } from "./side.ts";

export interface ChoiceOption {
  n: number;
  label: string;
  selected: boolean;
  // What the option means, as Claude wrote it in the picker (side channel).
  detail?: string;
}

export type Prompt =
  | { kind: "choice"; question: string; options: ChoiceOption[] }
  | {
      kind: "input";
      asksDone: boolean;
      asksSummary: boolean;
      about: About;
      questions: ChatQuestion[];
      // Read from Claude Code's hooks rather than from the screen.
      side?: boolean;
    }
  | { kind: "busy" }
  | { kind: "none" };

const OPTION = /^\s*(?:[│|]\s*)?([❯›>])?\s*(\d{1,2})\.\s+(.+?)\s*(?:[│|]\s*)?$/;
const BUSY = /esc to interrupt/i;
const INPUT_HINT = /\? for shortcuts|^\s*[│|]?\s*>\s|^\s*❯\s*$|^\s*>\s*$/;
const ASKS_DONE =
  /\b(?:tell me|type|say|reply(?: with)?|send|write)\s+["'“*`]*done\b|\bwhen you(?:'re| are) (?:finished|ready)[^.]*\bdone\b/i;

// What Claude Code's latest reply talks about: record ids, and hyphenated
// words the page matches against stage names.
export interface About {
  refs: string[];
  words: string[];
  // Findings the reply says are closed ("R-06 is closed").
  closed: string[];
}

const REF = /\b([RN]-\d+|N?FR\d+|US\d+(?:\.\d+)?|Q\d+)\b/g;
const WORD = /\b[a-z]+(?:-[a-z]+)+\b/g;
const SUMMARY_ASK = /looks correct/i;
const SUMMARY_CHANGE = /request changes/i;

// The reply is everything between the person's last echoed turn ("❯ text")
// and the input box's rule at the bottom.
export function lastReply(lines: string[]): string {
  let end = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*─{10,}/.test(lines[i] ?? "")) {
      end = i;
      if (/^\s*❯/.test(lines[i + 1] ?? "") || /^\s*>/.test(lines[i + 1] ?? "")) break;
    }
  }
  let start = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (/^\s*[❯>]\s+\S/.test(lines[i] ?? "")) {
      start = i + 1;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

// A numbered question Claude Code asked only in its chat reply.
export interface ChatQuestion {
  n: number;
  ref: string;
  text: string;
  options: string[];
  // One line per option, when the engine gave one.
  details?: string[];
  // The AI-DLC engine asked it; Claude only passes it on.
  engine?: boolean;
}

const ITEM = /^(\s*)(\d{1,2})\.\s+(.*)$/;

// Numbered items from 1 in the reply, where at least one is a question. A
// wrapped item's next lines are indented under it and join it.
export function chatQuestions(reply: string): ChatQuestion[] {
  const items: { n: number; text: string; indent: number }[] = [];
  let open = false;
  for (const raw of reply.split("\n")) {
    const m = ITEM.exec(raw);
    if (m && Number(m[2]) === items.length + 1) {
      items.push({ n: Number(m[2]), text: (m[3] ?? "").trim(), indent: (m[1] ?? "").length });
      open = true;
      continue;
    }
    const last = items.at(-1);
    if (open && last && raw.trim() !== "" && raw.length - raw.trimStart().length > last.indent) last.text += ` ${raw.trim()}`;
    else if (m && Number(m[2]) === 1) {
      // A second list starting at 1: keep only the later one.
      items.length = 0;
      items.push({ n: 1, text: (m[3] ?? "").trim(), indent: (m[1] ?? "").length });
    } else open = false;
  }
  if (items.length === 0 || !items.some((i) => i.text.includes("?"))) return lastAsk(reply);
  return items.map((i) => {
    const r = /^\*{0,2}((?:[RN]-\d+|Q\d+(?:\s+[A-Z])?|N?FR\d+|US\d+(?:\.\d+)?))\*{0,2}:\*{0,2}\s*(.*)$/.exec(i.text);
    const ref = r?.[1] ?? "";
    const text = (r ? (r[2] ?? "") : i.text).replace(/\*\*/g, "").trim();
    return { n: i.n, ref, text, options: optionsOf(text) };
  });
}

const REPLY_LETTER = /\b([Rr]eply|[Aa]nswer|[Tt]ype|[Ss]ay)\b\s+(?:with\s+)?\**([A-Z1-9])\**\s+or\s+\**([A-Z1-9])\**(?=[\s.,]|$)/;
const REPLY_WITH = /\b(reply|answer|type|say)\b[^"“]*["“][^"”]+["”][^"“]*\bor\b[^"“]*["“][^"”]+["”]/i;

// A reply that ends by asking one plain question ("Shall I take the stage to
// approval?") gets it as a single question, numbered 0. Status lines Claude
// Code prints after the reply (an agent that finished) are skipped.
function lastAsk(reply: string): ChatQuestion[] {
  const paras: string[] = [];
  let cur: string[] = [];
  for (const raw of reply.split("\n")) {
    const l = raw.trim();
    if (l === "" || /^[✻✶✳*·]\s|^[⎿>›]\s|^● (Agent|Bash|Read|Write|Edit|Update|Task)\b/.test(l)) {
      if (cur.length) paras.push(cur.join(" "));
      cur = [];
      continue;
    }
    cur.push(l.replace(/^●\s*/, ""));
  }
  if (cur.length) paras.push(cur.join(" "));
  // The last paragraph that asks: 'Reply "A. …" or "B. …"' gives its quoted
  // replies as the choices, typed exactly; otherwise its last question.
  const last = paras.findLast((p) => p.includes("?") || REPLY_WITH.test(p) || REPLY_LETTER.test(p) || /\b(?:[Rr]eply|[Tt]ell me|[Aa]nswer) with\b/.test(p));
  if (!last) return [];
  // 'Reply A or B to confirm', with the options listed above as "- A: …".
  const letters = REPLY_LETTER.exec(last);
  if (letters) {
    const keys = [letters[2] ?? "", letters[3] ?? ""];
    const details = keys.map((k) => {
      const line = reply.split("\n").find((l) => new RegExp(`^\\s*[-*•]?\\s*\\**${k}\\b[^:]{0,30}:\\**\\s*\\S`).test(l));
      return line ? line.replace(/^[^:]*:\**\s*/, "").replace(/\*\*/g, "").trim() : "";
    });
    const stem = reply.split("\n").map((l) => l.trim().replace(/^●\s*/, "")).find((l) => /^please (confirm|choose|pick)|:\s*$/i.test(l) && l.length > 8);
    return [{ n: 0, ref: "", text: stem ? stem.replace(/:\s*$/, "") : last, options: keys, details }];
  }
  const at = last.search(REPLY_WITH);
  if (at >= 0) {
    const sentence = last.slice(at);
    const quoted = [...sentence.matchAll(/["“]([^"”]{1,120})["”]/g)].map((m) => m[1] ?? "");
    if (quoted.length >= 2 && !quoted.some((q) => /^(looks correct|request changes)$/i.test(q))) return [{ n: 0, ref: "", text: last, options: quoted }];
  }
  // "Reply with where the pipeline runs and how the server starts." asks too, in words.
  if (!last.includes("?")) {
    const ask = (last.match(/[^.!]*\b(?:[Rr]eply|[Tt]ell me|[Aa]nswer) with\b[^.!]*[.!]?/) ?? [])[0]?.trim() ?? "";
    return ask.length >= 8 ? [{ n: 0, ref: "", text: ask, options: [] }] : [];
  }
  const text = (last.match(/[^.?!]*\?/g) ?? []).at(-1)?.trim() ?? "";
  if (text.length < 8 || /looks correct|request changes/i.test(text)) return [];
  return [{ n: 0, ref: "", text, options: optionsOf(text) }];
}

// "A, or B?" and "x, A or B, or C?" read as choices; anything else has none.
export function optionsOf(question: string): string[] {
  const q = question.replace(/\?\s*$/, "").trim();
  const parts = q.split(/,\s+or\s+/).flatMap((p, i) => {
    if (i > 0) return [p];
    const sub = p.split(/\s+or\s+/);
    if (sub.length === 1) return [p];
    // The stem before the first choice ends at its last comma: "what size should it state, 2 to 6".
    const head = sub[0] ?? "";
    const cut = head.lastIndexOf(", ");
    return [cut >= 0 ? head.slice(cut + 2) : head, ...sub.slice(1)];
  });
  const clean = parts.map((p) => p.trim()).filter((p) => p.length > 0);
  if (clean.length < 2 || clean.length > 4 || clean.some((p) => p.length > 120)) {
    // A yes-or-no question ("OK to rewrite it?", "Should I …?") gets Yes and No.
    return /^(ok|okay|should|shall|can|may|do you|is it ok|would you)\b/i.test(q) ? ["Yes", "No"] : [];
  }
  // The asking words belong to the question, not the first choice:
  // "Should I run one more review, or approve now?" offers "Run one more review".
  const first = (clean[0] ?? "").replace(ASKING, "");
  // "… before you approve" only says when; the button needs what.
  const short = (p: string) => {
    const cut = p.replace(/\s+before (?:you|I|we) \w+.*$/i, "");
    return cut.split(" ").length >= 2 ? cut : p;
  };
  return [first, ...clean.slice(1)].map(short).map((p) => p.charAt(0).toUpperCase() + p.slice(1));
}

const ASKING = /^(?:(?:so |then |and )?(?:should|shall|can|may) (?:I|we)|do you want (?:me|us) to|would you like (?:me|us) to|want me to|do you prefer (?:that I|to)?|would you prefer (?:that I|to)?)\s+/i;

export function aboutOf(text: string): About {
  return {
    refs: [...new Set([...text.matchAll(REF)].map((m) => m[1] ?? ""))].slice(0, 12),
    words: [...new Set(text.match(WORD) ?? [])].slice(0, 40),
    closed: [...new Set([...text.matchAll(/\b([RN]-\d+) (?:is|was|are) (?:now )?(?:closed|resolved|fixed)\b/g)].map((m) => m[1] ?? ""))],
  };
}

// Claude Code shows "Jump to bottom (ctrl+end)" while the person has scrolled
// its view back.
export function scrolledBack(screen: string[]): boolean {
  return screen.some((l) => /jump to bottom|ctrl\+end/i.test(l));
}

export function detectPrompt(screen: string[], side?: SideView): Prompt {
  const lines = screen.map((l) => l.replace(/\s+$/, ""));
  while (lines.length > 0 && (lines.at(-1) ?? "") === "") lines.pop();
  if (lines.length === 0) return { kind: "none" };
  const tail = lines.slice(-40);
  if (tail.slice(-8).some((l) => BUSY.test(l))) return { kind: "busy" };

  // A picker: consecutive numbered options from 1, one of them marked.
  const opts: { idx: number; opt: ChoiceOption }[] = [];
  tail.forEach((l, idx) => {
    const m = OPTION.exec(l);
    if (m) opts.push({ idx, opt: { n: Number(m[2]), label: (m[3] ?? "").trim(), selected: Boolean(m[1]) } });
  });
  for (let start = opts.length - 1; start >= 0; start--) {
    if (opts[start]?.opt.n !== 1) continue;
    const run = [opts[start]];
    for (let k = start + 1; k < opts.length && opts[k]?.opt.n === run.length + 1; k++) run.push(opts[k]);
    const clean = run.filter((r): r is { idx: number; opt: ChoiceOption } => r !== undefined);
    const lastIdx = clean.at(-1)?.idx ?? 0;
    // Claude Code hides its input box while a picker is open, so an input box
    // below the options means the picker was already answered.
    const inputBelow = tail.slice(lastIdx + 1).some((l) => INPUT_HINT.test(l));
    if (clean.length >= 2 && clean.some((r) => r.opt.selected) && !inputBelow) {
      const first = clean[0]?.idx ?? 0;
      let question = "";
      for (let i = first - 1; i >= Math.max(0, first - 6); i--) {
        const t = (tail[i] ?? "").replace(/[│|╭╮╰╯─]/g, "").trim();
        if (t !== "" && !/^[☐☒✔]/.test(t)) {
          question = t;
          break;
        }
      }
      const options = clean.map((r) => r.opt);
      // The picker as Claude wrote it: the one whose labels are on screen.
      const asked = side?.pickers.find((p) => options.some((o) => p.options.some((x) => x.label === o.label)));
      if (asked) {
        for (const o of options) {
          const d = asked.options.find((x) => x.label === o.label)?.description;
          if (d) o.detail = d;
        }
        question = asked.question;
      }
      return { kind: "choice", question, options };
    }
  }

  // Newer Claude Code draws its input as "❯ " between two rules, with a
  // suggested reply in grey after the marker.
  const last = tail.slice(-8);
  const boxed = last.some((l, i) => /^\s*❯(\s|$)/.test(l) && !OPTION.test(l) && /^\s*─{10,}/.test(last[i - 1] ?? ""));
  if (boxed || last.some((l) => INPUT_HINT.test(l))) {
    // Claude's reply as its hook sent it; read from the screen only without one.
    const reply = side?.reply ?? lastReply(lines);
    const above = side?.reply ?? tail.slice(-30).join("\n");
    const engine = side?.engine;
    const questions: ChatQuestion[] = engine
      ? [
          {
            n: 0,
            ref: "",
            text: engine.question,
            options: engine.choices.map((c) => c.label),
            details: engine.choices.map((c) => c.detail ?? ""),
            engine: true,
          },
        ]
      : chatQuestions(reply);
    return {
      kind: "input",
      ...(side?.reply !== undefined || engine ? { side: true } : {}),
      asksDone: questions.length === 0 && ASKS_DONE.test(above),
      questions,
      // AI-DLC takes the summary confirmation only as the person's own reply in chat.
      asksSummary: SUMMARY_ASK.test(reply) && SUMMARY_CHANGE.test(reply),
      about: aboutOf(reply),
    };
  }
  return { kind: "none" };
}
