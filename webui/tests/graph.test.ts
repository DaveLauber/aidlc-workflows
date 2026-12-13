// Checks the decision graph built from a record: which items appear, which
// links join them, and the contradictions with their ways out.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { actionChoices } from "../src/graph.ts";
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
    "Please resolve review finding R-01 (user-stories) with this choice: Remove US3.1.",
  );
});

test("a finding that does not say so draws no contradiction", () => {
  expect(g.edges.filter((e) => e.kind === "conflict" && e.src.includes("requirements-analysis/reviews"))).toEqual([]);
});

test("an option's conflict from the decisions file shows only while that option is possible", () => {
  expect(edge("conflict", "q:requirements-analysis:Q1", "q:intent-capture:Q1")?.conflict?.sideA).toBe("Option B of Q1");
});

test("a required action splits into choices only at ', or '", () => {
  expect(actionChoices("Do this, or do that.")).toEqual(["Do this", "Do that"]);
  expect(actionChoices("Add a target in seconds.")).toEqual(["Add a target in seconds."]);
});
