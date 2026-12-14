// Builds the page's view of one AI-DLC record (aidlc/spaces/<space>/intents/<dir>)
// from the files the engine already writes. Read-only: nothing here writes.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { buildGraph, findingIsOpen, findingResolutions, type Graph, type NamedAnswer, recheckMessage, type Resolution } from "./graph.ts";
import { type Question, readQuestionsFile } from "./questions.ts";

export interface IntentRef {
  space: string;
  dir: string;
  path: string;
  active: boolean;
}

export interface AuditEvent {
  time: string;
  event: string;
  title: string;
  fields: Record<string, string>;
}

export interface OptionDetail {
  summary?: string;
  pros?: string[];
  cons?: string[];
  changes?: string[];
}

export interface QuestionDetail {
  why_now?: string;
  recommendation?: string;
  options?: Record<string, OptionDetail>;
  conflicts?: { with: string; note: string; option?: string }[];
}

export interface StageView {
  slug: string;
  number: string;
  phase: string;
  status: "done" | "current" | "todo";
  questionsFile: string | null;
  // The Unit whose questions file is shown, for a stage run per Unit.
  unit: string | null;
  // Each Unit's progress through a Construction stage, read from its folder.
  units: { name: string; state: "done" | "started" | "todo" }[];
  questions: (Question & { detail: QuestionDetail | null })[];
}

export interface Finding {
  id: string;
  severity: string;
  location: string;
  finding: string;
  action: string;
  status: string;
  stage: string;
  review: string;
  refs: string[];
  open: boolean;
  // From a review whose verdict AI-DLC has not recorded yet.
  draft?: boolean;
  resolutions: Resolution[];
  recheck: string;
}

export interface Requirement {
  id: string;
  stage: string;
  sources: string[];
}

export interface LogEntry {
  time: string;
  kind: string;
  stage: string;
  text: string;
}

export interface RecordView {
  project: string;
  intents: IntentRef[];
  intent: IntentRef | null;
  scope: string;
  stages: StageView[];
  current: string | null;
  // Construction: the Unit in work, and the Unit whose files are shown.
  activeUnit?: string | null;
  shownUnit?: string | null;
  gatePending: string | null;
  requirements: Requirement[];
  findings: Finding[];
  log: LogEntry[];
  graph: Graph;
  readAt: string;
}

const PHASES: Record<string, string> = {
  "0": "initialization",
  "1": "ideation",
  "2": "inception",
  "3": "construction",
  "4": "operation",
};

function safeRead(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

function dirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

export function listIntents(project: string): IntentRef[] {
  const spacesRoot = join(project, "aidlc", "spaces");
  const activeSpace = (safeRead(join(project, "aidlc", "active-space")) ?? "").trim();
  const found: IntentRef[] = [];
  for (const space of dirs(spacesRoot)) {
    const intentsRoot = join(spacesRoot, space, "intents");
    const activeIntent = (safeRead(join(intentsRoot, "active-intent")) ?? "").trim();
    for (const dir of dirs(intentsRoot)) {
      const path = join(intentsRoot, dir);
      if (!existsSync(join(path, "aidlc-state.md"))) continue;
      found.push({ space, dir, path, active: dir === activeIntent && (activeSpace === "" || activeSpace === space) });
    }
  }
  return found;
}

// The record the page shows when the person has not picked one: the active
// cursor's, else the one whose state changed last.
export function defaultIntent(intents: IntentRef[]): IntentRef | null {
  const active = intents.find((i) => i.active);
  if (active) return active;
  let best: IntentRef | null = null;
  let bestTime = -1;
  for (const i of intents) {
    const t = statSync(join(i.path, "aidlc-state.md")).mtimeMs;
    if (t > bestTime) {
      best = i;
      bestTime = t;
    }
  }
  return best;
}

function stateField(state: string, name: string): string {
  const m = new RegExp(`^- \\*\\*${name}\\*\\*:[ \\t]*(.*)$`, "m").exec(state);
  return (m?.[1] ?? "").trim();
}

export function parseAudit(text: string): AuditEvent[] {
  const events: AuditEvent[] = [];
  for (const chunk of text.split(/\n---\s*\n/)) {
    const fields: Record<string, string> = {};
    let title = "";
    for (const line of chunk.split(/\r?\n/)) {
      const h = /^##\s+(.*)$/.exec(line);
      if (h) title = (h[1] ?? "").trim();
      const f = /^\*\*([^*]+)\*\*:\s?(.*)$/.exec(line);
      if (f) fields[(f[1] ?? "").trim()] = (f[2] ?? "").trim();
    }
    if (fields.Event && fields.Timestamp) {
      events.push({ time: fields.Timestamp, event: fields.Event, title, fields });
    }
  }
  return events;
}

function readAudit(intentPath: string): AuditEvent[] {
  const all: AuditEvent[] = [];
  for (const dir of [join(intentPath, "audit"), join(intentPath, ".aidlc-engine", "audit")]) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    for (const n of names) all.push(...parseAudit(safeRead(join(dir, n)) ?? ""));
  }
  // Stable sort keeps a shard's own order for events in the same second.
  return all.map((e, i) => ({ e, i })).sort((a, b) => a.e.time.localeCompare(b.e.time) || a.i - b.i).map((x) => x.e);
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function walk(root: string, match: (name: string) => boolean, out: string[] = []): string[] {
  let entries: import("node:fs").Dirent[] = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "audit") continue;
    const p = join(root, e.name);
    if (e.isDirectory()) walk(p, match, out);
    else if (e.isFile() && match(e.name)) out.push(p);
  }
  return out;
}

export function sidecarPath(questionsFile: string): string {
  return questionsFile.replace(/\.md$/, ".decisions.json");
}

function readSidecar(questionsFile: string): Record<string, QuestionDetail> {
  const raw = safeRead(sidecarPath(questionsFile));
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as { questions?: Record<string, QuestionDetail> };
    return parsed && typeof parsed.questions === "object" && parsed.questions !== null ? parsed.questions : {};
  } catch {
    return {};
  }
}

// A review lists its findings in one or more tables: "Findings", or "Prior
// findings" (ID, Now, Severity, Note) and "New findings". Columns are read by
// their header. Anything after the review's Summary is an older list AI-DLC
// appends for the record, not this review's findings, so it is skipped.
const FINDING_ID = /^[A-Z]{1,2}-\d+$/;
function parseFindings(text: string, stage: string, review: string): Finding[] {
  const out: Finding[] = [];
  let header: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#{1,6}\s*|\*\*)\s*Summary\b/i.test(line)) break;
    if (!line.trim().startsWith("|")) {
      header = null;
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (!FINDING_ID.test(cells[0] ?? "")) {
      if (/^id$/i.test(cells[0] ?? "")) header = cells.map((c) => c.toLowerCase());
      continue;
    }
    const col = (...names: string[]) => {
      const i = header ? header.findIndex((h) => names.some((n) => h.startsWith(n))) : -1;
      return i >= 0 ? (cells[i] ?? "") : "";
    };
    const [id = "", severity = "", location = "", finding = "", action = "", status = ""] = header ? [cells[0], col("severity"), col("location"), col("finding", "note"), col("required action", "action"), col("status", "now")] : cells;
    if (!severity) continue;
    const refs = [...new Set([...`${location} ${finding} ${action}`.matchAll(/\b(N?FR\d+|US\d+(?:\.\d+)?|Q\d+)\b/g)].map((m) => m[1] ?? ""))];
    const f = { id, severity, location, finding, action, status, stage, review, refs };
    out.push({ ...f, open: findingIsOpen(f), resolutions: findingResolutions(f), recheck: recheckMessage(f) });
  }
  return out;
}

function safeMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

// A stage runs once per Unit when its definition says `for_each: unit-of-work`;
// read from the install in the project, else the stages that ship that way.
const PER_UNIT = new Set(["functional-design", "nfr-requirements", "nfr-design", "infrastructure-design", "code-generation"]);
function runsPerUnit(project: string, slug: string): boolean {
  for (const dir of [".claude", ".kiro", ".codex", ".aidlc", ".cursor", ".opencode", ".github"]) {
    const def = safeRead(join(project, dir, "aidlc-common", "stages", "construction", `${slug}.md`));
    if (def !== null) return /^for_each:\s*unit-of-work\s*$/m.test(def);
  }
  return PER_UNIT.has(slug);
}

function planUnits(intentPath: string): string[] {
  try {
    const g = JSON.parse(readFileSync(join(intentPath, "runtime-graph.json"), "utf-8")) as { bolt_dag?: { units?: { name?: unknown }[] } };
    return (g.bolt_dag?.units ?? []).flatMap((u) => (typeof u.name === "string" ? [u.name] : []));
  } catch {
    return [];
  }
}

// A Unit's stage folder: nothing yet, only questions and notes (started), or
// the stage's own documents (done).
const NOT_OUTPUT = /(-questions\.md|\.decisions\.json|^memory\.md)$/;
function unitStageState(dir: string): "done" | "started" | "todo" {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return "todo";
  }
  return names.some((n) => !NOT_OUTPUT.test(n)) ? "done" : "started";
}

// construction/<unit>/<stage>/<file>
function unitOf(path: string, intentPath: string): string | null {
  const parts = relative(intentPath, path).split(sep);
  return parts.length === 4 && parts[0] === "construction" ? (parts[1] ?? null) : null;
}

function stageOf(path: string, intentPath: string): string {
  const parts = relative(intentPath, path).split(sep);
  return parts.length >= 2 ? (parts.at(-2) ?? "") : "";
}

function logText(e: AuditEvent): string | null {
  const f = e.fields;
  switch (e.event) {
    case "STAGE_STARTED":
      return "Stage started";
    case "STAGE_COMPLETED":
      return "Stage completed";
    case "STAGE_AWAITING_APPROVAL":
      return "Waiting for your approval";
    case "GATE_APPROVED":
      return `You approved: ${f["Person Reply"] ?? f["User Input"] ?? "Approve"}`;
    case "GATE_REJECTED":
      return `You asked for changes: ${(f.Feedback ?? "").replace(/\\n/g, " ")}`;
    case "QUESTION_ANSWERED":
      return `You answered: ${f["Person Reply"] ?? f.Details ?? ""}${f.Details && f.Details !== f["Person Reply"] ? ` (${f.Details})` : ""}`;
    case "SUMMARY_CONFIRMATION_RECORDED":
      return `Summary confirmed: ${f["Person Reply"] ?? f.Details ?? ""}`;
    case "QUESTION_REPLIED":
      return `${f.Question ?? "Question"}: ${f.Reply ?? ""}`;
    case "STAGE_JUMPED":
      return `Went ${(f.Direction ?? "").toLowerCase()} from ${f.Source ?? "?"} to ${f.Target ?? "?"}`;
    default:
      return null;
  }
}

export function readRecord(project: string, pick?: { space: string; dir: string }, unitPick?: string): RecordView {
  const intents = listIntents(project);
  const intent = (pick && intents.find((i) => i.space === pick.space && i.dir === pick.dir)) || defaultIntent(intents);
  const view: RecordView = {
    project,
    intents,
    intent,
    scope: "",
    stages: [],
    current: null,
    gatePending: null,
    requirements: [],
    findings: [],
    log: [],
    graph: { nodes: [], edges: [] },
    readAt: new Date().toISOString(),
  };
  if (!intent) return view;
  const state = safeRead(join(intent.path, "aidlc-state.md")) ?? "";
  view.scope = stateField(state, "Scope");
  const planned = [...stateField(state, "Stages to Execute").matchAll(/(\d+)\.(\d+)\s*\(([^)]+)\)/g)].map((m) => ({
    number: `${m[1]}.${m[2]}`,
    phase: PHASES[m[1] ?? ""] ?? "",
    slug: (m[3] ?? "").trim(),
  }));
  const inProgress = stateField(state, "In Progress");
  const events = readAudit(intent.path);

  // Stage status from the record: a backward jump reopens every stage after its target.
  const status = new Map<string, StageView["status"]>();
  const order = planned.map((p) => p.slug);
  let awaiting: string | null = null;
  for (const e of events) {
    const stage = e.fields.Stage ?? "";
    if (e.event === "STAGE_COMPLETED") status.set(stage, "done");
    if (e.event === "STAGE_STARTED" && status.get(stage) !== "done") status.set(stage, "current");
    if (e.event === "STAGE_JUMPED" && (e.fields.Direction ?? "") === "BACKWARD") {
      const from = order.indexOf(e.fields.Target ?? "");
      if (from >= 0) for (const s of order.slice(from)) status.set(s, "todo");
      awaiting = null;
    }
    if (e.event === "STAGE_AWAITING_APPROVAL") awaiting = stage;
    if ((e.event === "GATE_APPROVED" || e.event === "GATE_REJECTED") && stage === awaiting) awaiting = null;
    const text = logText(e);
    if (text !== null) view.log.push({ time: e.time, kind: e.event, stage, text });
  }
  view.gatePending = awaiting;
  view.log.reverse();
  if (view.log.length > 300) view.log.length = 300;

  // The Units of the current plan; a construction/<dir> of an earlier plan is left out.
  const units = planUnits(intent.path);
  const qFiles = walk(intent.path, (n) => n.endsWith("-questions.md")).filter((f) => {
    const u = unitOf(f, intent.path);
    return u === null || units.length === 0 || units.includes(u);
  });
  // Construction runs its stages once per Unit, Unit by Unit. The Unit in work
  // is the first one in the plan with a stage started, else the first one not
  // through every stage; its stage in work is the one started, else the first
  // one it has not done. The state file names only the first stage.
  const conStages = planned.filter((p) => p.phase === "construction" && runsPerUnit(project, p.slug)).map((p) => p.slug);
  // The audit says it exactly: UNIT_COMPLETED closes a Unit's stage, and any
  // event naming the stage and the Unit means it started. Without such events
  // the Unit folders are read instead.
  const unitAudit = new Map<string, "done" | "started">();
  for (const e of events) {
    const u = e.fields.Unit;
    const sl = e.fields.Stage;
    if (!u || !sl) continue;
    if (e.event === "UNIT_COMPLETED") unitAudit.set(`${u}|${sl}`, "done");
    else if (e.event === "UNIT_STARTED") unitAudit.set(`${u}|${sl}`, "started");
    else if (!unitAudit.has(`${u}|${sl}`)) unitAudit.set(`${u}|${sl}`, "started");
  }
  const unitStates = new Map(
    units.map((u) => [
      u,
      conStages.map((sl) => (unitAudit.size ? (unitAudit.get(`${u}|${sl}`) ?? "todo") : unitStageState(join(intent.path, "construction", u, sl)))),
    ]),
  );
  const activeUnit =
    conStages.length === 0
      ? null
      : units.find((u) => unitStates.get(u)?.includes("started")) ?? units.find((u) => unitStates.get(u)?.some((x) => x !== "done")) ?? units.at(-1) ?? null;
  let activeStage: string | null = null;
  if (activeUnit && conStages.includes(inProgress)) {
    const st = unitStates.get(activeUnit) ?? [];
    const i = st.indexOf("started");
    activeStage = conStages[i >= 0 ? i : st.findIndex((x) => x !== "done")] ?? null;
  }
  view.activeUnit = activeUnit;
  const shownUnit = unitPick && units.includes(unitPick) ? unitPick : activeUnit;
  view.shownUnit = shownUnit;

  // A Construction stage has one questions file per Unit: the shown Unit's.
  // Without a plan of Units, the file with blank answers, else the newest.
  const byStage = new Map<string, string>();
  const rank = (f: string) => {
    let open = false;
    try {
      open = readQuestionsFile(f).questions.some((q) => !q.answered);
    } catch {
      // An unreadable file ranks by its age alone.
    }
    return { open, mtime: safeMtime(f) };
  };
  const ranks = new Map(qFiles.map((f) => [f, rank(f)]));
  for (const f of qFiles) {
    const slug = stageOf(f, intent.path);
    const u = unitOf(f, intent.path);
    if (u !== null && shownUnit !== null && u !== shownUnit) continue;
    const had = byStage.get(slug);
    const a = ranks.get(f);
    const b = had ? ranks.get(had) : undefined;
    if (!b || !a || (a.open && !b.open) || (a.open === b.open && a.mtime > b.mtime)) byStage.set(slug, f);
  }

  for (const p of planned) {
    const file = byStage.get(p.slug) ?? null;
    let questions: StageView["questions"] = [];
    if (file) {
      const details = readSidecar(file);
      try {
        questions = readQuestionsFile(file).questions.map((q) => ({ ...q, detail: details[q.id] ?? null }));
      } catch {
        questions = [];
      }
    }
    let st = status.get(p.slug) ?? "todo";
    const now = activeStage ?? inProgress;
    if (p.slug === now) st = "current";
    else if (st === "current") st = "done";
    // Under Unit by Unit, a stage the Unit in work has passed is done for it.
    if (activeStage && conStages.includes(p.slug) && st !== "current") {
      st = conStages.indexOf(p.slug) < conStages.indexOf(activeStage) ? "done" : "todo";
    }
    view.stages.push({
      ...p,
      status: st,
      questionsFile: file ? relative(project, file) : null,
      unit: file ? unitOf(file, intent.path) : null,
      units: conStages.includes(p.slug) ? units.map((u) => ({ name: u, state: unitStates.get(u)?.[conStages.indexOf(p.slug)] ?? "todo" })) : [],
      questions,
    });
  }
  view.current = activeStage ?? (inProgress || null);

  const traceFiles = walk(intent.path, (n) => n === "traceability.json");
  const requirementSources: { id: string; stage: string; sources: string[]; file: string }[] = [];
  for (const f of traceFiles) {
    try {
      const parsed = JSON.parse(safeRead(f) ?? "{}") as { requirements?: { id?: unknown; sources?: unknown }[] };
      for (const r of parsed.requirements ?? []) {
        if (typeof r.id !== "string") continue;
        const sources = Array.isArray(r.sources) ? r.sources.filter((s): s is string => typeof s === "string") : [];
        view.requirements.push({ id: r.id, stage: basename(dirname(f)), sources });
        requirementSources.push({ id: r.id, stage: basename(dirname(f)), sources, file: relative(project, f) });
      }
    } catch {
      /* a half-written file is read again on the next change */
    }
  }

  // Only the newest review per stage counts: older rounds were superseded.
  // The newest review per stage: a recorded copy (reviews/review-NN.md), or a
  // stage review the reviewer has written whose verdict is not recorded yet,
  // which AI-DLC keeps under .aidlc-engine/reviews/<stage>/stage/ until then.
  const latest = new Map<string, { file: string; at: number; draft: boolean }>();
  const offer = (stage: string, file: string, draft: boolean) => {
    const at = mtime(file);
    const prev = latest.get(stage);
    if (!prev || at > prev.at) latest.set(stage, { file, at, draft });
  };
  // A Unit's review counts only for the Unit shown.
  for (const f of walk(intent.path, (n) => /^review-\d+\.md$/.test(n))) {
    const parts = relative(intent.path, f).split(sep);
    if (parts[0] === "construction" && parts.length === 5 && shownUnit !== null && parts[1] !== shownUnit) continue;
    offer(basename(dirname(dirname(f))), f, false);
  }
  const engineReviews = join(intent.path, ".aidlc-engine", "reviews");
  for (const f of walk(engineReviews, (n) => n.endsWith(".review.md"))) {
    const [stage, level, unit] = relative(engineReviews, f).split(sep);
    if (stage && (level === "stage" || (level === "units" && unit === shownUnit))) offer(stage, f, true);
  }
  for (const [stage, r] of latest) {
    view.findings.push(...parseFindings(safeRead(r.file) ?? "", stage, relative(project, r.file)).map((f) => ({ ...f, draft: r.draft })));
  }
  // A finding that names one of the person's answers offers changing that answer first.
  for (const f of view.findings) {
    const qs = view.stages.find((s) => s.slug === f.stage)?.questions ?? [];
    const answers: NamedAnswer[] = [];
    for (const id of new Set(`${f.location} ${f.finding}`.match(/\bQ\d+\b/g) ?? [])) {
      const q = qs.find((x) => x.id === id && x.answered);
      if (!q) continue;
      const opt = q.options.find((o) => o.key === q.chosen);
      answers.push({ q: id, says: opt ? `${opt.key}. ${opt.text}` : q.answer });
    }
    if (answers.length) f.resolutions = findingResolutions(f, answers);
  }
  // The Units' story map, and what each stage of the shown Unit traced.
  const unitStories: { unit: string; story: string; file: string }[] = [];
  for (const f of walk(intent.path, (n) => n === "unit-of-work-story-map.md")) {
    for (const line of (safeRead(f) ?? "").split(/\r?\n/)) {
      const c = line.split("|").map((x) => x.trim());
      const story = c[1] ?? "";
      const unit = units.find((u) => c.slice(2).includes(u)) ?? null;
      if (/^US\d+(?:\.\d+)?$/.test(story) && unit) unitStories.push({ unit, story, file: relative(project, f) });
    }
  }
  const unitTraces: { unit: string; stage: string; file: string; docs: string[]; coverage: { id: string; status: string; target: string }[] }[] = [];
  if (shownUnit) {
    for (const stage of conStages) {
      const dir = join(intent.path, "construction", shownUnit, stage);
      const f = join(dir, "traceability.json");
      const raw = safeRead(f);
      if (!raw) continue;
      try {
        const t = JSON.parse(raw) as { coverage?: { id?: unknown; status?: unknown; target?: unknown }[] };
        const coverage = (t.coverage ?? []).flatMap((c) => (typeof c.id === "string" ? [{ id: c.id, status: String(c.status ?? ""), target: String(c.target ?? "") }] : []));
        const docs = readdirSync(dir).filter((n) => n.endsWith(".md") && !NOT_OUTPUT.test(n));
        unitTraces.push({ unit: shownUnit, stage, file: relative(project, f), docs, coverage });
      } catch {
        /* half-written; read again on the next change */
      }
    }
  }

  view.graph = buildGraph({
    unitStories,
    unitTraces,
    project,
    stages: view.stages,
    requirementSources,
    requirementFiles: walk(intent.path, (n) => n === "requirements.md"),
    storyFiles: walk(intent.path, (n) => n === "stories.md"),
    storyTraceFiles: traceFiles.filter((f) => /"coverage"\s*:/.test(safeRead(f) ?? "")),
    findings: view.findings,
    sidecars: qFiles
      .map((f) => sidecarPath(f))
      .filter((f) => existsSync(f))
      .map((f) => {
        let data: unknown = {};
        try {
          data = JSON.parse(safeRead(f) ?? "{}");
        } catch {
          /* half-written; read again on the next change */
        }
        return { file: relative(project, f), data };
      }),
  });
  return view;
}
