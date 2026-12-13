// Reads what Claude Code is waiting for from the visible terminal screen, so
// the page can offer the matching buttons. This is a display hint only: a
// button always types what the person would type, and the terminal stays
// usable when a screen is read wrong.

export interface ChoiceOption {
  n: number;
  label: string;
  selected: boolean;
}

export type Prompt =
  | { kind: "choice"; question: string; options: ChoiceOption[] }
  | { kind: "input"; asksDone: boolean; asksSummary: boolean; about: About }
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
}

const REF = /\b(R-\d+|N?FR\d+|US\d+(?:\.\d+)?|Q\d+)\b/g;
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

export function aboutOf(text: string): About {
  return {
    refs: [...new Set([...text.matchAll(REF)].map((m) => m[1] ?? ""))].slice(0, 12),
    words: [...new Set(text.match(WORD) ?? [])].slice(0, 40),
  };
}

export function detectPrompt(screen: string[]): Prompt {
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
      return { kind: "choice", question, options: clean.map((r) => r.opt) };
    }
  }

  // Newer Claude Code draws its input as "❯ " between two rules, with a
  // suggested reply in grey after the marker.
  const last = tail.slice(-8);
  const boxed = last.some((l, i) => /^\s*❯(\s|$)/.test(l) && !OPTION.test(l) && /^\s*─{10,}/.test(last[i - 1] ?? ""));
  if (boxed || last.some((l) => INPUT_HINT.test(l))) {
    const above = tail.slice(-30).join("\n");
    const reply = lastReply(lines);
    return {
      kind: "input",
      asksDone: ASKS_DONE.test(above),
      // AI-DLC takes the summary confirmation only as the person's own reply in chat.
      asksSummary: SUMMARY_ASK.test(reply) && SUMMARY_CHANGE.test(reply),
      about: aboutOf(reply),
    };
  }
  return { kind: "none" };
}
