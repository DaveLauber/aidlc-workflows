// Checks the decision graph built from a record: which items appear, which
// links join them, and the contradictions with their ways out.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionChoices, findingIsOpen } from "../src/graph.ts";
import { readRecord } from "../src/record.ts";

const g = readRecord(join(import.meta.dir, "fixtures", "sample")).graph;
const edge = (kind: string, a: string, b: string) =>
  g.edges.find((e) => e.kind === kind && ((e.a === a && e.b === b) || (e.a === b && e.b === a)));

test("answers, requirements, stories and findings become nodes with their words", () => {
  const fr3 = g.nodes.find((n) => n.id === "r:FR3");
  expect(fr3?.title).toBe("Anyone in the household can delete an item");
  expect(fr3?.text).toBe("Pass/fail: Any member's delete removes the item for all");
  const us1 = g.nodes.find((n) => n.id === "s:US1.1");
  expect(us1?.title).toBe("See the shared list");
  expect(us1?.state).toBe("must");
  expect(g.nodes.find((n) => n.id === "q:intent-capture:Q1")?.label).toBe("intent Q1 → A");
});

test("links say where they come from", () => {
  expect(edge("source", "q:intent-capture:Q1", "r:FR1")?.src).toContain("requirements-analysis/traceability.json");
  expect(edge("covers", "r:FR3", "s:US3.1")).toBeDefined();
  expect(edge("names", "f:user-stories:R-01", "s:US2.1")?.src).toContain("review-01.md");
});

test("a finding that says two items contradict each other draws a contradiction with its ways out", () => {
  const c = edge("conflict", "s:US2.1", "s:US3.1");
  expect(c?.conflict?.resolutions.map((r) => r.label)).toEqual([
    "Remove US3.1",
    "Change FR3 and US2.1 so that only the owner deletes",
  ]);
  expect(c?.conflict?.resolutions[0]?.message).toBe(
    "Please resolve review finding R-01 (user-stories) with this choice: Remove US3.1. Then have the reviewer re-check R-01 so it is closed.",
  );
  expect(c?.conflict?.finding).toEqual({ id: "R-01", stage: "user-stories" });
});

test("an open finding carries its fixes and the re-check request", () => {
  const rec = readRecord(join(import.meta.dir, "fixtures", "sample"));
  const f = rec.findings.find((x) => x.id === "R-01" && x.stage === "user-stories");
  expect(f?.open).toBe(true);
  expect(f?.resolutions).toHaveLength(2);
  expect(f?.recheck).toBe("Please have the reviewer re-check review finding R-01 (user-stories) now that it is fixed, so it is closed.");
});

test("a finding the reviewer closed draws no contradiction any more", () => {
  const root = mkdtempSync(join(tmpdir(), "webui-closed-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), root, { recursive: true });
  const review = join(root, "aidlc/spaces/default/intents/260101-todo-app/inception/user-stories/reviews/review-02.md");
  const first = readFileSync(review.replace("review-02", "review-01"), "utf8");
  writeFileSync(review, first.replace(/\| New \|$/m, "| Fixed |"));
  const rec = readRecord(root);
  expect(rec.findings.find((x) => x.id === "R-01" && x.stage === "user-stories")?.open).toBe(false);
  expect(rec.graph.edges.some((e) => e.kind === "conflict" && e.src.includes("R-01"))).toBe(false);
  rmSync(root, { recursive: true, force: true });
});

test("finding status words", () => {
  for (const s of ["Fixed", "Resolved", "closed", "Verified"]) expect(findingIsOpen({ status: s })).toBe(false);
  for (const s of ["New", "Still applies", "Open"]) expect(findingIsOpen({ status: s })).toBe(true);
});

test("a finding that does not say so draws no contradiction", () => {
  expect(g.edges.filter((e) => e.kind === "conflict" && e.src.includes("requirements-analysis/reviews"))).toEqual([]);
});

test("an option's conflict from the decisions file shows only while that option is possible", () => {
  expect(edge("conflict", "q:requirements-analysis:Q1", "q:intent-capture:Q1")?.conflict?.sideA).toBe("Option B of Q1");
});

test("a required action splits into choices only at ', or '", () => {
  expect(actionChoices("Do this, or do that.")).toEqual(["Do this", "Do that"]);
  expect(actionChoices("Add a target in seconds.")).toEqual(["Add a target in seconds"]);
});

test("a finding that names one of my answers offers changing that answer first", () => {
  const root = mkdtempSync(join(tmpdir(), "webui-answer-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), root, { recursive: true });
  const dir = join(root, "aidlc/spaces/default/intents/260101-todo-app/ideation/intent-capture/reviews");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "review-01.md"),
    "| ID | Severity | Location | Finding | Required action | Status |\n|---|---|---|---|---|---|\n| R-04 | Major | intent.md | Q1 says one thing and the statement another. | Reword the statement. | New |\n",
  );
  const f = readRecord(root).findings.find((x) => x.stage === "intent-capture" && x.id === "R-04");
  expect(f?.resolutions.map((r) => r.label)).toEqual(["Change my answer to Q1", "Reword the statement"]);
  expect(f?.resolutions[0]?.recommended).toBe(true);
  expect(f?.resolutions[0]?.message).toContain("ask me how to change it");
  expect(f?.resolutions[1]?.effects).toContain("the next review can find this again");
  rmSync(root, { recursive: true, force: true });
});

test("a question that names a requirement or story is linked to it", () => {
  const project = mkdtempSync(join(tmpdir(), "webui-qnames-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), project, { recursive: true });
  const file = join(project, "aidlc/spaces/default/intents/260101-todo-app/inception/requirements-analysis/requirements-analysis-questions.md");
  writeFileSync(file, `${readFileSync(file, "utf-8")}\n## Q9. How fast is a delete shown?\n\nA. At once, as FR3 says\nB. On the next refresh of US1\n\n[Answer]:\n`);
  const graph = readRecord(project).graph;
  const has = (b: string) => graph.edges.some((e) => e.kind === "names" && e.a === "q:requirements-analysis:Q9" && e.b === b);
  expect(has("r:FR3")).toBe(true);
  expect(has("s:US1.1")).toBe(true);
  rmSync(project, { recursive: true, force: true });
});

test("a Unit's stories and what its stages traced become unit items with their links", () => {
  const project = mkdtempSync(join(tmpdir(), "webui-unitgraph-"));
  cpSync(join(import.meta.dir, "fixtures", "sample"), project, { recursive: true });
  const intent = join(project, "aidlc/spaces/default/intents/260101-todo-app");
  const statePath = join(intent, "aidlc-state.md");
  writeFileSync(statePath, readFileSync(statePath, "utf-8").replace("2.4 (user-stories)", "2.4 (user-stories), 2.7 (units-generation), 3.1 (functional-design)").replace("**In Progress**: requirements-analysis", "**In Progress**: functional-design"));
  writeFileSync(join(intent, "runtime-graph.json"), JSON.stringify({ bolt_dag: { units: [{ name: "u1-list" }] } }));
  mkdirSync(join(intent, "inception/units-generation"), { recursive: true });
  writeFileSync(join(intent, "inception/units-generation/unit-of-work-story-map.md"), "| Story | Unit | Directory |\n|---|---|---|\n| US1.1 | U1 | u1-list |\n");
  const fd = join(intent, "construction/u1-list/functional-design");
  mkdirSync(fd, { recursive: true });
  writeFileSync(join(fd, "rules.md"), "# Rules\n");
  writeFileSync(join(fd, "functional-design-questions.md"), "## Q1. Sort?\n\nA. Yes\n\n[Answer]: A\n");
  writeFileSync(join(fd, "traceability.json"), JSON.stringify({ coverage: [{ id: "FR3", status: "OK", target: "rules.md BR1" }, { id: "US1.1", status: "Deferred", target: "later" }] }));
  const cg = join(intent, "construction/u1-list/code-generation");
  mkdirSync(cg, { recursive: true });
  writeFileSync(join(cg, "traceability.json"), JSON.stringify({ coverage: [{ id: "AC2.1.1", status: "OK", target: "src/a.ts" }, { id: "BR1", status: "OK", target: "src/b.ts" }] }));
  writeFileSync(statePath, readFileSync(statePath, "utf-8").replace("3.1 (functional-design)", "3.1 (functional-design), 3.5 (code-generation)"));
  const gr = readRecord(project).graph;
  const has = (kind: string, a: string, b: string) => gr.edges.some((e) => e.kind === kind && e.a === a && e.b === b);
  // Code Generation traces acceptance criteria and the design's own ids.
  expect(has("covers", "s:US2.1", "d:code-generation:u1-list")).toBe(true);
  expect(has("covers", "d:functional-design:u1-list", "d:code-generation:u1-list")).toBe(true);
  expect(has("covers", "s:US1.1", "d:units-generation:u1-list")).toBe(true);
  expect(has("covers", "r:FR3", "d:functional-design:u1-list")).toBe(true);
  expect(has("source", "q:functional-design:Q1", "d:functional-design:u1-list")).toBe(true);
  expect(gr.nodes.find((n) => n.id === "d:functional-design:u1-list")).toMatchObject({ title: "rules.md", text: "2 items traced, 1 deferred", state: "deferred" });
  rmSync(project, { recursive: true, force: true });
});
