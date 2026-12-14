// Checks the read-only view of a record built from the files AI-DLC writes.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAudit, readRecord } from "../src/record.ts";

const PROJECT = join(import.meta.dir, "fixtures", "sample");

test("stages, the current stage and its questions come from state, audit and questions files", () => {
  const v = readRecord(PROJECT);
  expect(v.intent?.dir).toBe("260101-todo-app");
  expect(v.scope).toBe("mvp");
  expect(v.current).toBe("requirements-analysis");
  expect(v.stages.map((s) => [s.slug, s.phase, s.status])).toEqual([
    ["workspace-scaffold", "initialization", "done"],
    ["intent-capture", "ideation", "done"],
    ["requirements-analysis", "inception", "current"],
    ["user-stories", "inception", "todo"],
  ]);
  const ra = v.stages[2];
  expect(ra?.questionsFile).toBe(
    "aidlc/spaces/default/intents/260101-todo-app/inception/requirements-analysis/requirements-analysis-questions.md",
  );
  expect(ra?.questions.map((q) => q.answered)).toEqual([false, false, false]);
});

test("the pros and cons sidecar attaches to its question", () => {
  const ra = readRecord(PROJECT).stages[2];
  const q1 = ra?.questions[0];
  expect(q1?.detail?.recommendation).toBe("A");
  expect(q1?.detail?.options?.B?.cons).toContain("Parents cannot tidy the list");
  expect(ra?.questions[1]?.detail).toBeNull();
});

test("requirements, review findings and the decision log are read", () => {
  const v = readRecord(PROJECT);
  expect(v.requirements.map((r) => r.id)).toEqual(["FR1", "FR2", "FR3"]);
  expect(v.findings.map((f) => [f.id, f.severity, f.refs])).toEqual([
    ["R-01", "Major", ["FR3", "Q1"]],
    ["R-02", "Minor", ["FR2"]],
    ["R-01", "Major", ["US3.1", "US2.1", "FR3"]],
  ]);
  expect(v.log[0]?.kind).toBe("STAGE_STARTED");
  expect(v.log.some((e) => e.text === "You approved: Approve" && e.stage === "intent-capture")).toBe(true);
});

test("a backward jump reopens the stages after its target", () => {
  const events = parseAudit(
    [
      "## Stage Jump\n**Timestamp**: 2026-01-02T00:00:00Z\n**Event**: STAGE_JUMPED\n**Direction**: BACKWARD\n**Target**: intent-capture",
      "## Gate\n**Timestamp**: 2026-01-02T00:00:01Z\n**Event**: GATE_APPROVED\n**Stage**: intent-capture",
    ].join("\n\n---\n\n"),
  );
  expect(events.map((e) => e.event)).toEqual(["STAGE_JUMPED", "GATE_APPROVED"]);
  expect(events[0]?.fields.Target).toBe("intent-capture");
});

test("a project with no record gives an empty view", () => {
  const v = readRecord(join(import.meta.dir, "fixtures"));
  expect(v.intent).toBeNull();
  expect(v.stages).toEqual([]);
});

test("a stage review whose verdict is not recorded yet wins over an older recorded copy", () => {
  const root = mkdtempSync(join(tmpdir(), "webui-draft-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), root, { recursive: true });
  const intent = join(root, "aidlc/spaces/default/intents/260101-todo-app");
  const dir = join(intent, ".aidlc-engine/reviews/user-stories/stage/abc123");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "1.deadbeef.review.md"),
    "## Review\n\n| ID | Severity | Location | Finding | Required action | Status |\n|---|---|---|---|---|---|\n| R-01 | Critical | stories.md | US2.1 is wrong. | Fix US2.1. | New |\n",
  );
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(dir, "1.deadbeef.review.md"), future, future);
  const f = readRecord(root).findings.filter((x) => x.stage === "user-stories");
  expect(f).toHaveLength(1);
  expect(f[0]).toMatchObject({ id: "R-01", severity: "Critical", draft: true });
  rmSync(root, { recursive: true, force: true });
});

test("prior and new findings are read by their headers, and the older list after the Summary is skipped", () => {
  const root = mkdtempSync(join(tmpdir(), "webui-prior-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), root, { recursive: true });
  const dir = join(root, "aidlc/spaces/default/intents/260101-todo-app/inception/user-stories/reviews");
  writeFileSync(
    join(dir, "review-02.md"),
    [
      "## Review",
      "### Prior findings",
      "| ID | Now | Severity | Note |",
      "|---|---|---|---|",
      "| R-01 | Resolved | Major | US3.1 is gone. |",
      "| R-02 | Unresolved | Minor | Still vague. |",
      "### New findings",
      "| ID | Severity | Location | Finding | Required action | Status |",
      "|---|---|---|---|---|---|",
      "| N-01 | Major | stories.md | US2.1 names no owner. | Name the owner. | New |",
      "### Summary",
      "Two left.",
      "### Findings",
      "| ID | Severity | Location | Finding | Required action | Status |",
      "|---|---|---|---|---|---|",
      "| R-09 | Major | old | Old finding. | Old. | New |",
    ].join("\n"),
  );
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(dir, "review-02.md"), future, future);
  const f = readRecord(root).findings.filter((x) => x.stage === "user-stories");
  expect(f.map((x) => [x.id, x.severity, x.status, x.open])).toEqual([
    ["R-01", "Major", "Resolved", false],
    ["R-02", "Minor", "Unresolved", true],
    ["N-01", "Major", "New", true],
  ]);
  expect(f[0]?.finding).toBe("US3.1 is gone.");
  rmSync(root, { recursive: true, force: true });
});

test("a stage run per Unit shows the Unit's questions file that is in work, and names the Unit", () => {
  const project = mkdtempSync(join(tmpdir(), "webui-units-"));
  cpSync(PROJECT, project, { recursive: true });
  const intent = join(project, "aidlc/spaces/default/intents/260101-todo-app");
  const src = join(intent, "inception/requirements-analysis/requirements-analysis-questions.md");
  const done = join(intent, "construction/U1/requirements-analysis");
  const open = join(intent, "construction/u2-next/requirements-analysis");
  mkdirSync(done, { recursive: true });
  mkdirSync(open, { recursive: true });
  rmSync(src);
  writeFileSync(join(open, "requirements-analysis-questions.md"), "# Q\n\n## Q1. Open one?\n\nA. Yes\nB. No\n\n[Answer]:\n");
  writeFileSync(join(done, "requirements-analysis-questions.md"), "# Q\n\n## Q1. Old one?\n\nA. Yes\nB. No\n\n[Answer]: B\n");
  // The finished Unit's file was touched last, yet the open one is in work.
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(done, "requirements-analysis-questions.md"), later, later);
  const st = readRecord(project).stages.find((s) => s.slug === "requirements-analysis");
  expect(st?.unit).toBe("u2-next");
  expect(st?.questions.map((q) => q.title)).toEqual(["Open one?"]);
  rmSync(project, { recursive: true, force: true });
});

test("Construction Units come from the plan: an earlier plan's Unit folders are left out", () => {
  const project = mkdtempSync(join(tmpdir(), "webui-plan-"));
  cpSync(PROJECT, project, { recursive: true });
  const intent = join(project, "aidlc/spaces/default/intents/260101-todo-app");
  writeFileSync(join(intent, "runtime-graph.json"), JSON.stringify({ bolt_dag: { units: [{ name: "u1-skeleton" }, { name: "u2-more" }] } }));
  const old = join(intent, "construction/U1/requirements-analysis");
  const cur = join(intent, "construction/u1-skeleton/requirements-analysis");
  mkdirSync(old, { recursive: true });
  mkdirSync(cur, { recursive: true });
  rmSync(join(intent, "inception/requirements-analysis/requirements-analysis-questions.md"));
  writeFileSync(join(old, "requirements-analysis-questions.md"), "# Q\n\n## Q1. Stale?\n\nA. Yes\n\n[Answer]:\n");
  writeFileSync(join(cur, "requirements-analysis-questions.md"), "# Q\n\n## Q1. Current?\n\nA. Yes\n\n[Answer]: A\n");
  writeFileSync(join(cur, "rules.md"), "# Rules\n");
  const st = readRecord(project).stages.find((s) => s.slug === "requirements-analysis");
  expect(st?.unit).toBe("u1-skeleton");
  expect(st?.questions.map((q) => q.title)).toEqual(["Current?"]);
  rmSync(project, { recursive: true, force: true });
});

test("Unit by Unit: the Unit in work and its stage come from the Unit folders, and any Unit can be shown", () => {
  const project = mkdtempSync(join(tmpdir(), "webui-unitwork-"));
  cpSync(PROJECT, project, { recursive: true });
  const intent = join(project, "aidlc/spaces/default/intents/260101-todo-app");
  const statePath = join(intent, "aidlc-state.md");
  writeFileSync(
    statePath,
    readFileSync(statePath, "utf-8")
      .replace("2.4 (user-stories)", "2.4 (user-stories), 3.1 (functional-design), 3.2 (nfr-requirements), 3.5 (code-generation)")
      .replace("**In Progress**: requirements-analysis", "**In Progress**: functional-design"),
  );
  writeFileSync(join(intent, "runtime-graph.json"), JSON.stringify({ bolt_dag: { units: [{ name: "u1" }, { name: "u2" }] } }));
  const put = (unit: string, stage: string, files: Record<string, string>) => {
    const dir = join(intent, "construction", unit, stage);
    mkdirSync(dir, { recursive: true });
    for (const [n, t] of Object.entries(files)) writeFileSync(join(dir, n), t);
  };
  put("u1", "functional-design", { "rules.md": "# R\n", "functional-design-questions.md": "## Q1. U1 rule?\n\nA. Yes\n\n[Answer]: A\n" });
  put("u1", "nfr-requirements", { "nfr.md": "# N\n" });
  put("u1", "code-generation", { "code-generation-questions.md": "## Q1. Deploy where?\n\nA. Here\n\n[Answer]:\n" });
  put("u2", "functional-design", { "functional-design-questions.md": "## Q1. U2 rule?\n\nA. Yes\n\n[Answer]:\n" });
  const v = readRecord(project);
  expect(v.activeUnit).toBe("u1");
  expect(v.current).toBe("code-generation");
  expect(v.stages.find((s) => s.slug === "functional-design")?.status).toBe("done");
  expect(v.stages.find((s) => s.slug === "code-generation")?.units).toEqual([
    { name: "u1", state: "started" },
    { name: "u2", state: "todo" },
  ]);
  expect(v.stages.find((s) => s.slug === "functional-design")?.questions.map((q) => q.title)).toEqual(["U1 rule?"]);
  const u2 = readRecord(project, undefined, "u2");
  expect(u2.shownUnit).toBe("u2");
  expect(u2.stages.find((s) => s.slug === "functional-design")?.questions.map((q) => q.title)).toEqual(["U2 rule?"]);
  rmSync(project, { recursive: true, force: true });
});
