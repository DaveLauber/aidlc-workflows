// Drives the local server the way the page does: token checks, a click that
// writes an answer, the Done button, and Accept / Change on a picker, against
// a stand-in for Claude Code.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/main.ts";

const FILE = "aidlc/spaces/default/intents/260101-todo-app/inception/requirements-analysis/requirements-analysis-questions.md";
const project = mkdtempSync(join(tmpdir(), "webui-srv-"));
cpSync(join(import.meta.dir, "fixtures", "sample"), project, { recursive: true });
let srv: ReturnType<typeof startServer>;
let base = "";
let screen = "";
let ws: WebSocket;

beforeAll(async () => {
  srv = startServer({ project, port: 0, claude: ["bun", join(import.meta.dir, "fixtures", "fake-claude.ts")] });
  base = `http://127.0.0.1:${srv.server.port}`;
  ws = new WebSocket(`ws://127.0.0.1:${srv.server.port}/ws?t=${srv.token}`);
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.type === "out") screen += m.data;
  };
  await new Promise((r) => (ws.onopen = r));
});

afterAll(() => {
  ws.close();
  srv.session.stop();
  srv.server.stop(true);
});

const call = (path: string, body?: unknown, token = srv.token) =>
  fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "x-webui-token": token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out; screen was:\n${screen.slice(-800)}`);
    await Bun.sleep(50);
  }
}

test("requests without the start-up token, or from another host name, are refused", async () => {
  expect((await call("/api/record", undefined, "wrong")).status).toBe(403);
  const rebound = await fetch(`${base}/api/record`, { headers: { host: "evil.example", "x-webui-token": srv.token } });
  expect(rebound.status).toBe(403);
  expect((await fetch(`${base}/ws?t=wrong`)).status).toBe(403);
});

test("a click writes the answer, and only into a questions file of the record", async () => {
  const ok = await call("/api/answer", { file: FILE, question: "Q1", key: "A", expected: "" });
  expect(await ok.json()).toEqual({ ok: true, written: "A" });
  expect(readFileSync(join(project, FILE), "utf-8")).toContain("[Answer]: A");
  const stale = await call("/api/answer", { file: FILE, question: "Q1", key: "B", expected: "" });
  expect(stale.status).toBe(409);
  const outside = await call("/api/answer", {
    file: "aidlc/spaces/default/intents/260101-todo-app/aidlc-state.md",
    question: "Q1",
    key: "A",
    expected: "",
  });
  expect(outside.status).toBe(409);
});

test("Done types done, Accept and Change pick from the picker, a change request is typed", async () => {
  await call("/api/session/start", { mode: "new" });
  await waitFor(() => srv.session.prompt().kind === "input");
  expect(srv.session.prompt()).toMatchObject({ kind: "input", asksDone: true });

  await call("/api/done", {});
  await waitFor(() => srv.session.prompt().kind === "choice");
  const p = srv.session.prompt();
  expect(p.kind === "choice" && p.options.map((o) => o.label)).toEqual(["Looks correct", "Request changes"]);

  await call("/api/choose", { n: 2 });
  await waitFor(() => screen.includes("What should change?") && srv.session.prompt().kind === "input");
  await call("/api/type", { text: "Please address R-01" });
  await waitFor(() => screen.includes("Got your change request: Please address R-01"));

  await call("/api/done", {});
  await waitFor(() => srv.session.prompt().kind === "choice");
  await call("/api/choose", { n: 1 });
  await waitFor(() => screen.includes("Approve Requirements Analysis and continue?"));
  await call("/api/choose", { n: 1 });
  await waitFor(() => screen.includes("Approved. Moving on to User Stories."));
}, 20000);

test("the side channel: hooks need their own token, and the engine's question wins over the screen", async () => {
  const denied = await fetch(`${base}/api/hook`, { method: "POST", headers: { "x-webui-hook": "wrong" }, body: "{}" });
  expect(denied.status).toBe(403);
  const st = (await (await call("/api/record")).json()) as { session: { command: string } };
  expect(st.session.command).not.toContain("--settings");
  await waitFor(() => srv.session.prompt().kind === "input");
  await call("/api/type", { text: "engine" });
  await waitFor(() => screen.includes("Shall I delete everything?") && srv.session.side.snapshot()?.reply !== undefined);
  await waitFor(() => srv.session.prompt().kind === "input");
  const p = srv.session.prompt();
  expect(p).toMatchObject({ kind: "input", side: true });
  if (p.kind !== "input") throw new Error("not input");
  expect(p.questions).toEqual([
    {
      n: 0,
      ref: "",
      text: "Redo Intent Capture with your change?",
      options: ["Keep the change and carry on", "Redo Intent Capture"],
      details: ["Nothing is redone", ""],
      engine: true,
    },
  ]);
  expect(p.about.refs).toContain("US3");
  // The person's next message clears it.
  await call("/api/type", { text: "hello" });
  await waitFor(() => screen.includes("Noted: hello"));
  await waitFor(() => {
    const q = srv.session.prompt();
    return q.kind === "input" && q.questions.length === 0;
  });
}, 20000);
