// Turns a record's files into one graph of the person's decisions: answers,
// requirements, stories and review findings, and the links between them, each
// link with the file it comes from. Read-only, like record.ts.
import { readFileSync } from "node:fs";
import { relative } from "node:path";

// d: what a Unit's stage built (its traceability), or a Unit and its stories.
export type NodeKind = "q" | "r" | "s" | "d" | "f";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  stage: string;
  label: string;
  title: string;
  text: string;
  state: string;
}

export interface Resolution {
  label: string;
  effects?: string;
  recommended?: boolean;
  message: string;
}

export interface Contradiction {
  sideA: string;
  sideB: string;
  why: string;
  // The review finding this contradiction comes from, so the page can ask for its re-check.
  finding?: { id: string; stage: string };
  resolutions: Resolution[];
}

export interface GraphEdge {
  a: string;
  b: string;
  kind: "source" | "covers" | "names" | "conflict";
  why: string;
  src: string;
  conflict?: Contradiction;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphInput {
  project: string;
  stages: { slug: string; questionsFile: string | null; questions: { id: string; title: string; answer: string; answered: boolean; chosen: string | null; detail: unknown; context?: string; options?: { text: string }[] }[] }[];
  requirementSources: { id: string; stage: string; sources: string[]; file: string }[];
  requirementFiles: string[];
  storyFiles: string[];
  storyTraceFiles: string[];
  findings: { id: string; severity: string; finding: string; action: string; status: string; stage: string; review: string; location: string; resolutions?: Resolution[] }[];
  sidecars: { file: string; data: unknown }[];
  // The Units' story map (units-generation), and each shown Unit stage's traceability.
  unitStories?: { unit: string; story: string; file: string }[];
  unitTraces?: { unit: string; stage: string; file: string; docs: string[]; coverage: { id: string; status: string; target: string }[] }[];
}

const qid = (stage: string, q: string) => `q:${stage}:${q}`;
const rid = (id: string) => `r:${id}`;
const sid = (id: string) => `s:${id}`;
const fid = (stage: string, id: string) => `f:${stage}:${id}`;

function read(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

const cells = (line: string) =>
  line
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());

// A finding that says items it names contradict each other, as opposed to one
// that is contradicted by something outside the graph.
const SAYS_CONFLICT =
  /contradict each other|conflict with each other|\b(?:these|both|the two|the three)\b[^.]{0,60}\b(?:conflict|contradict|disagree)/i;

// "requirements:Q10" names a stage by the first word (or whole) of its slug.
export function stageForWord(word: string, slugs: string[]): string | null {
  return slugs.find((s) => s === word) ?? slugs.find((s) => s.split("-")[0] === word) ?? null;
}

// The ways out a finding's "Required action" offers, when it lists them as
// "do this, or do that". One action stays one resolution.
export function actionChoices(action: string): string[] {
  const parts = action
    .split(/,\s+or\s+/)
    .map((p) => p.trim().replace(/\.$/, ""))
    .filter((p) => p.length > 0);
  if (parts.length < 2) return [action.trim().replace(/\.$/, "")];
  return parts.map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1)));
}

// A review finding stays open until the reviewer writes it as closed in a later review.
export const CLOSED_STATUS = /\b(resolved|fixed|closed|verified|withdrawn|done)\b/i;

export function findingIsOpen(f: { status: string }): boolean {
  return !CLOSED_STATUS.test(f.status);
}

// A fix alone leaves the finding "New": only the reviewer's re-check closes it, so every fix asks for one.
export function fixMessage(f: { id: string; stage: string }, choice: string): string {
  return `Please resolve review finding ${f.id} (${f.stage}) with this choice: ${choice}. Then have the reviewer re-check ${f.id} so it is closed.`;
}

export function recheckMessage(f: { id: string; stage: string }): string {
  return `Please have the reviewer re-check review finding ${f.id} (${f.stage}) now that it is fixed, so it is closed.`;
}

// An answer of the person's that a finding names: its id and what it says now.
export interface NamedAnswer {
  q: string;
  says: string;
}

// When a finding names one of the person's answers, the clash starts there. A
// fix that only edits documents leaves that answer as it is, so the next
// review finds the same clash again; changing the answer comes first.
export function findingResolutions(f: { id: string; stage: string; action: string }, answers: NamedAnswer[] = []): Resolution[] {
  const fromAnswers: Resolution[] = answers.map((a, i) => ({
    label: `Change my answer to ${a.q}`,
    effects: `${a.q} now says: "${a.says}". Claude asks you what it should say, updates ${a.q} and then the documents, so the next review can't find this again.`,
    recommended: i === 0,
    message: `Please resolve review finding ${f.id} (${f.stage}) at its source: my answer to ${a.q} ("${a.says}") is part of the clash. Show me what ${a.q} says now and ask me how to change it. Then update ${a.q} in the questions file and the documents to match, and have the reviewer re-check ${f.id} so it is closed.`,
  }));
  const named = answers.map((a) => a.q).join(" and ");
  const fromAction = (/^(none|n\/a|-)?\.?$/i.test(f.action.trim()) ? [] : actionChoices(f.action)).map((choice) => ({
    label: choice,
    ...(named ? { effects: `Only changes the documents. While ${named} still says what it says now, the next review can find this again.` } : {}),
    message: fixMessage(f, choice),
  }));
  return [...fromAnswers, ...fromAction];
}

export function buildGraph(input: GraphInput): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const slugs = input.stages.map((s) => s.slug);
  const rel = (p: string) => relative(input.project, p);
  const add = (n: GraphNode) => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
  };
  const link = (e: GraphEdge) => {
    if (e.a === e.b || !nodes.has(e.a) || !nodes.has(e.b)) return;
    const key = `${e.kind}|${[e.a, e.b].sort().join("|")}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(e);
  };

  for (const st of input.stages) {
    for (const q of st.questions) {
      add({
        id: qid(st.slug, q.id),
        kind: "q",
        stage: st.slug,
        label: `${st.slug.split("-")[0]} ${q.id}${q.answered ? ` → ${q.chosen ?? "answered"}` : " · open"}`,
        title: q.title,
        text: q.answered ? `Your answer: ${q.answer}` : "Not answered yet.",
        state: q.answered ? "answered" : "open",
      });
    }
  }

  // Requirements: titles and criteria from the requirements tables.
  for (const file of input.requirementFiles) {
    for (const line of read(file).split(/\r?\n/)) {
      const c = cells(line);
      if (c.length >= 2 && /^N?FR\d+$/.test(c[0] ?? "")) {
        const id = c[0] ?? "";
        add({
          id: rid(id),
          kind: "r",
          stage: "requirements-analysis",
          label: id,
          title: c[1] ?? "",
          text: c[2] ? `Pass/fail: ${c[2]}` : "",
          state: "",
        });
      }
    }
  }
  for (const r of input.requirementSources) {
    add({ id: rid(r.id), kind: "r", stage: r.stage, label: r.id, title: "", text: "", state: "" });
  }

  // Stories: "### US9.1: Title [Must] [FR14]".
  const storyIds: string[] = [];
  for (const file of input.storyFiles) {
    const lines = read(file).split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = /^#{2,4}\s+(US\d+(?:\.\d+)?):\s*(.*)$/.exec(line);
      if (!m) return;
      const id = m[1] ?? "";
      const head = m[2] ?? "";
      const body: string[] = [];
      for (let k = i + 1; k < lines.length && !/^#{1,4}\s/.test(lines[k] ?? ""); k++) {
        if ((lines[k] ?? "").trim() !== "") body.push((lines[k] ?? "").trim());
      }
      storyIds.push(id);
      add({
        id: sid(id),
        kind: "s",
        stage: "user-stories",
        label: id,
        title: head.replace(/\s*\[[^\]]*\]/g, "").trim(),
        text: body.join("\n"),
        state: /\[Must\]/.test(head) ? "must" : "",
      });
      for (const ref of head.match(/\bN?FR\d+\b/g) ?? []) {
        add({ id: rid(ref), kind: "r", stage: "requirements-analysis", label: ref, title: "", text: "", state: "" });
        link({ a: rid(ref), b: sid(id), kind: "covers", why: `${id} is a story that delivers ${ref}.`, src: rel(file) });
      }
    });
  }
  for (const file of input.storyTraceFiles) {
    try {
      const t = JSON.parse(read(file)) as { coverage?: { id?: unknown; target?: unknown }[] };
      for (const c of t.coverage ?? []) {
        if (typeof c.id !== "string" || typeof c.target !== "string") continue;
        for (const s of c.target.match(/\bUS\d+(?:\.\d+)?\b/g) ?? []) {
          link({ a: rid(c.id), b: sid(s), kind: "covers", why: `${s} is a story that delivers ${c.id}.`, src: rel(file) });
        }
      }
    } catch {
      /* half-written; read again on the next change */
    }
  }

  // A question that names a requirement or story is about it: a later stage's
  // question ("FR5 sets the rule") is linked to what it builds on.
  for (const st of input.stages) {
    for (const q of st.questions) {
      const text = [q.title, q.context ?? "", ...(q.options ?? []).map((o) => o.text)].join(" ");
      for (const ref of new Set(text.match(/\b(?:N?FR\d+|US\d+(?:\.\d+)?)\b/g) ?? [])) {
        const target = /^N?FR/.test(ref) ? rid(ref) : (() => {
          const s = storyIds.includes(ref) ? ref : storyIds.find((x) => x.startsWith(`${ref}.`));
          return s ? sid(s) : null;
        })();
        if (!target) continue;
        link({ a: qid(st.slug, q.id), b: target, kind: "names", why: `${st.slug} ${q.id} is about ${ref}.`, src: st.questionsFile ?? "" });
      }
    }
  }

  // Units: which stories each one builds, and what each Unit stage built from
  // which requirement or story.
  const target = (ref: string) => {
    if (/^N?FR\d+$/.test(ref)) return rid(ref);
    const st = storyIds.includes(ref) ? ref : storyIds.find((x) => x.startsWith(`${ref}.`));
    return st ? sid(st) : null;
  };
  for (const us of input.unitStories ?? []) {
    const id = `d:units-generation:${us.unit}`;
    add({ id, kind: "d", stage: "units-generation", label: us.unit, title: "Unit of work", text: "", state: "" });
    const node = nodes.get(id);
    if (node) node.text = node.text ? `${node.text}, ${us.story}` : `Builds ${us.story}`;
    const t = target(us.story);
    if (t) link({ a: t, b: id, kind: "covers", why: `${us.unit} builds ${us.story}.`, src: us.file });
  }
  for (const ut of input.unitTraces ?? []) {
    const id = `d:${ut.stage}:${ut.unit}`;
    const deferred = ut.coverage.filter((c) => /defer/i.test(c.status)).length;
    add({
      id,
      kind: "d",
      stage: ut.stage,
      label: `${ut.unit}`,
      title: ut.docs.join(", ") || ut.stage,
      text: `${ut.coverage.length} items traced${deferred ? `, ${deferred} deferred` : ""}`,
      state: deferred ? "deferred" : "",
    });
    for (const c of ut.coverage) {
      const why = `${ut.unit} ${ut.stage}: ${c.id} is ${c.status}${c.target ? `, ${c.target}` : ""}.`;
      // An acceptance criterion (AC3.1.1) belongs to its story (US3.1).
      const ac = /^AC(\d+\.\d+)\.\d+$/.exec(c.id);
      const t = target(ac ? `US${ac[1]}` : c.id);
      if (t) {
        link({ a: t, b: id, kind: "covers", why, src: ut.file });
        continue;
      }
      // An id an earlier stage of the Unit made (a rule BR2.1, an NFR5.1) links the two stages.
      const from = (input.unitTraces ?? []).find((o) => o !== ut && o.unit === ut.unit && o.coverage.some((x) => new RegExp(`\\b${c.id.replace(/\./g, "\\.")}\\b`).test(x.target)));
      if (from) link({ a: `d:${from.stage}:${from.unit}`, b: id, kind: "covers", why: `${c.id} comes from ${from.stage}. ${why}`, src: ut.file });
    }
    const st = input.stages.find((x) => x.slug === ut.stage);
    for (const q of st?.questions ?? []) {
      if (!q.answered || q.id === "Summary") continue;
      link({ a: qid(ut.stage, q.id), b: id, kind: "source", why: `${ut.unit} ${ut.stage} rests on your answer to ${q.id} (${q.answer}).`, src: st?.questionsFile ?? "" });
    }
  }

  // Requirement sources: which answers each requirement rests on.
  for (const r of input.requirementSources) {
    for (const s of r.sources) {
      const m = /^([a-z-]+):(Q\d+)$/.exec(s);
      const stage = m ? stageForWord(m[1] ?? "", slugs) : null;
      if (!m || !stage) continue;
      const q = nodes.get(qid(stage, m[2] ?? ""));
      link({
        a: qid(stage, m[2] ?? ""),
        b: rid(r.id),
        kind: "source",
        why: `${r.id} rests on your answer to ${stage} ${m[2]}${q && q.state === "answered" ? ` (${q.text.replace(/^Your answer: /, "")})` : ""}.`,
        src: r.file,
      });
    }
  }

  // A short story reference ("US18") means that story's first part.
  const storyRef = (ref: string) => (storyIds.includes(ref) ? ref : (storyIds.find((s) => s.startsWith(`${ref}.`)) ?? null));

  for (const f of input.findings) {
    const id = fid(f.stage, f.id);
    add({ id, kind: "f", stage: f.stage, label: `${f.id} ${f.severity}`, title: f.finding, text: f.action, state: findingIsOpen(f) ? f.severity : `${f.severity} closed` });
    const named: string[] = [];
    for (const ref of new Set(`${f.location} ${f.finding} ${f.action}`.match(/\b(?:N?FR\d+|US\d+(?:\.\d+)?|Q\d+)\b/g) ?? [])) {
      let target: string | null = null;
      if (/^N?FR/.test(ref)) target = rid(ref);
      else if (ref.startsWith("US")) {
        const s = storyRef(ref);
        target = s ? sid(s) : null;
      } else target = qid(f.stage, ref);
      if (!target || !nodes.has(target)) continue;
      named.push(target);
      link({ a: id, b: target, kind: "names", why: `Finding ${f.id} names ${nodes.get(target)?.label}.`, src: f.review });
    }
    // A finding that says two items contradict each other draws the ⊗ between the first two it names.
    if (SAYS_CONFLICT.test(f.finding) && findingIsOpen(f)) {
      const pair = pickPair(named);
      if (pair) {
        const [a, b] = pair;
        link({
          a,
          b,
          kind: "conflict",
          why: f.finding,
          src: `${f.review} (finding ${f.id}, ${f.severity})`,
          conflict: {
            sideA: nodes.get(a)?.title ?? "",
            sideB: nodes.get(b)?.title ?? "",
            why: f.finding,
            finding: { id: f.id, stage: f.stage },
            resolutions: f.resolutions ?? findingResolutions(f),
          },
        });
      }
    }
  }

  // Contradictions and option conflicts the agent wrote into the decisions files.
  for (const sc of input.sidecars) {
    const stage = input.stages.find((s) => s.questionsFile && sc.file.startsWith(s.questionsFile.replace(/\.md$/, "")))?.slug ?? "";
    const data = sc.data as {
      questions?: Record<string, { conflicts?: { with?: string; note?: string; option?: string; resolutions?: Resolution[] }[] }>;
      contradictions?: { between?: string[]; finding?: string; why?: string; sides?: string[]; resolutions?: Resolution[] }[];
    };
    const resolve = (ref: string): string | null => {
      const m = /^([a-z-]+):(Q\d+)$/.exec(ref);
      if (m) {
        const st = stageForWord(m[1] ?? "", slugs);
        return st ? qid(st, m[2] ?? "") : null;
      }
      if (/^Q\d+$/.test(ref)) return qid(stage, ref);
      if (/^N?FR\d+$/.test(ref)) return rid(ref);
      if (/^US\d/.test(ref)) {
        const s = storyRef(ref);
        return s ? sid(s) : null;
      }
      return null;
    };
    for (const [q, d] of Object.entries(data.questions ?? {})) {
      const a = qid(stage, q);
      const node = nodes.get(a);
      for (const c of d.conflicts ?? []) {
        const b = resolve(c.with ?? "");
        if (!b) continue;
        // An option's conflict counts while that option is chosen, or before any answer.
        const answer = node?.label.match(/→ (\S+)$/)?.[1];
        if (c.option && node?.state === "answered" && answer !== c.option) continue;
        link({
          a,
          b,
          kind: "conflict",
          why: c.note ?? "",
          src: sc.file,
          conflict: {
            sideA: c.option ? `Option ${c.option} of ${q}` : (node?.title ?? q),
            sideB: nodes.get(b)?.title || nodes.get(b)?.text || "",
            why: c.note ?? "",
            resolutions: c.resolutions ?? [],
          },
        });
      }
    }
    for (const c of data.contradictions ?? []) {
      const [x, y] = (c.between ?? []).map(resolve);
      if (!x || !y) continue;
      const f = c.finding ? input.findings.find((r) => r.id === c.finding && (r.stage === stage || !stage)) ?? input.findings.find((r) => r.id === c.finding) : undefined;
      if (f && !findingIsOpen(f)) continue;
      link({
        a: x,
        b: y,
        kind: "conflict",
        why: c.why ?? "",
        src: `${sc.file}${c.finding ? ` (finding ${c.finding})` : ""}`,
        conflict: {
          sideA: c.sides?.[0] ?? nodes.get(x)?.title ?? "",
          sideB: c.sides?.[1] ?? nodes.get(y)?.title ?? "",
          why: c.why ?? "",
          ...(f ? { finding: { id: f.id, stage: f.stage } } : {}),
          resolutions: c.resolutions ?? [],
        },
      });
    }
  }
  return { nodes: [...nodes.values()], edges };
}

// Prefer two items of the same kind (two stories, two requirements).
function pickPair(named: string[]): [string, string] | null {
  for (const k of ["s:", "r:", "q:"]) {
    const same = named.filter((n) => n.startsWith(k));
    if (same.length >= 2) return [same[0] ?? "", same[1] ?? ""];
  }
  return named.length >= 2 ? [named[0] ?? "", named[1] ?? ""] : null;
}
