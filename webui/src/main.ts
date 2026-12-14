#!/usr/bin/env bun
// aidlc-webui: a local page for steering an AI-DLC run in Claude Code.
//
//   bun webui/src/main.ts --project /path/to/project [--port 4777] [--claude "claude"]
//
// Binds to 127.0.0.1 only. Every request carries the token printed in the
// start-up URL, so another site open in the browser cannot drive the terminal.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, realpathSync, watch } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ServerWebSocket } from "bun";
import { AnswerConflict, writeAnswer } from "./questions.ts";
import { readRecord } from "./record.ts";
import { ensurePlugin, type PluginStatus } from "./plugin.ts";
import { Session } from "./session.ts";
import { hookSettings } from "./side.ts";

interface Options {
  project: string;
  port: number;
  claude: string[];
  // Install or update the webui-decisions plugin in Claude Code at start.
  pluginUpdate?: boolean;
  // Switch on the listen-only hooks for the sessions the page starts.
  sideChannel?: boolean;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { project: process.cwd(), port: 4777, claude: ["claude"], pluginUpdate: true, sideChannel: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--project") opts.project = next();
    else if (a === "--port") opts.port = Number(next());
    else if (a === "--claude") opts.claude = next().split(/\s+/).filter(Boolean);
    else if (a === "--no-plugin-update") opts.pluginUpdate = false;
    else if (a === "--no-side-channel") opts.sideChannel = false;
    else if (a === "--help" || a === "-h") {
      console.log("usage: aidlc-webui [--project DIR] [--port 4777] [--claude 'claude'] [--no-plugin-update] [--no-side-channel]");
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  opts.project = resolve(opts.project);
  return opts;
}

const PUBLIC = join(import.meta.dir, "..", "public");
const MODULES = join(import.meta.dir, "..", "node_modules");
const STATIC: Record<string, string> = {
  "/": join(PUBLIC, "index.html"),
  "/app.js": join(PUBLIC, "app.js"),
  "/style.css": join(PUBLIC, "style.css"),
  "/vendor/xterm.js": join(MODULES, "@xterm", "xterm", "lib", "xterm.js"),
  "/vendor/xterm.css": join(MODULES, "@xterm", "xterm", "css", "xterm.css"),
  "/vendor/addon-fit.js": join(MODULES, "@xterm", "addon-fit", "lib", "addon-fit.js"),
};

function sameToken(a: string | null, b: string): boolean {
  if (a === null) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// A questions file inside the picked record, reached without a link.
function questionsFileInside(intentPath: string, project: string, rel: string): string {
  const abs = resolve(project, rel);
  const real = realpathSync(abs);
  const root = realpathSync(intentPath);
  if (!real.startsWith(root + sep) || !real.endsWith("-questions.md")) {
    throw new AnswerConflict("That file is not a questions file of this record.");
  }
  return real;
}

export function startServer(opts: Options) {
  const token = randomBytes(18).toString("base64url");
  const hookToken = randomBytes(18).toString("base64url");
  type WS = ServerWebSocket<undefined>;
  const clients = new Set<WS>();
  const send = (msg: unknown) => {
    const s = JSON.stringify(msg);
    for (const c of clients) c.send(s);
  };
  const session = new Session(opts.project, {
    output: (data) => send({ type: "out", data }),
    prompt: (prompt) => send({ type: "prompt", prompt }),
    exit: (code) => send({ type: "session", running: false, code }),
  });

  let plugin: PluginStatus | null = null;
  const checkPlugin = () =>
    ensurePlugin({ repo: join(import.meta.dir, "..", ".."), claude: opts.claude })
      .then((p) => {
        // A session started before the update finished still runs with the old rules.
        plugin = session.running && p.state !== "current" ? { ...p, note: `${p.note} Claude Code is already running: end it and click Continue last session to use them.` } : p;
        console.log(plugin.note);
        send({ type: "plugin", plugin });
      })
      .catch((e) => {
        plugin = { state: "failed", version: "", note: `Could not check the webui-decisions plugin: ${e}` };
        send({ type: "plugin", plugin });
      });
  if (opts.pluginUpdate) checkPlugin();

  let pending: ReturnType<typeof setTimeout> | null = null;
  const aidlcDir = join(opts.project, "aidlc");
  if (existsSync(aidlcDir)) {
    try {
      watch(aidlcDir, { recursive: true }, () => {
        if (pending) clearTimeout(pending);
        pending = setTimeout(() => send({ type: "record" }), 400);
      });
    } catch {
      setInterval(() => send({ type: "record" }), 5000);
    }
  } else {
    setInterval(() => send({ type: "record" }), 5000);
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port,
    async fetch(req, srv) {
      const url = new URL(req.url);
      const host = req.headers.get("host") ?? "";
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return new Response("Forbidden host", { status: 403 });
      const file = STATIC[url.pathname];
      if (file && req.method === "GET") return new Response(Bun.file(file));

      if (url.pathname === "/ws") {
        if (!sameToken(url.searchParams.get("t"), token)) return new Response("Forbidden", { status: 403 });
        return srv.upgrade(req, { data: undefined }) ? undefined : new Response("Upgrade failed", { status: 400 });
      }
      if (!url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
      // Claude Code's hooks: listen only. An empty 200 tells Claude Code nothing.
      if (url.pathname === "/api/hook" && req.method === "POST") {
        if (!sameToken(req.headers.get("x-webui-hook"), hookToken)) return new Response(null, { status: 403 });
        try {
          const event = await req.json();
          if (event && typeof event === "object" && !Array.isArray(event)) session.hook(event as Record<string, unknown>);
        } catch {
          // A body that is not JSON is ignored.
        }
        return new Response(null, { status: 200 });
      }
      if (!sameToken(req.headers.get("x-webui-token"), token)) return json({ error: "Open the page from the link the server printed." }, 403);

      try {
        const body = req.method === "POST" ? ((await req.json()) as Record<string, unknown>) : {};
        const pick = (src: Record<string, unknown> | URLSearchParams) => {
          const g = (k: string) => (src instanceof URLSearchParams ? src.get(k) : src[k]);
          const space = g("space");
          const dir = g("dir");
          return typeof space === "string" && typeof dir === "string" ? { space, dir } : undefined;
        };
        switch (url.pathname) {
          case "/api/record":
            return json({ ...readRecord(opts.project, pick(url.searchParams), url.searchParams.get("unit") ?? undefined), session: status() });
          case "/api/answer": {
            const record = readRecord(opts.project, pick(body), typeof body.unit === "string" ? body.unit : undefined);
            if (!record.intent) return json({ error: "No AI-DLC record found in this project." }, 400);
            const path = questionsFileInside(record.intent.path, opts.project, String(body.file ?? ""));
            const written = writeAnswer(
              path,
              String(body.question ?? ""),
              { key: String(body.key ?? ""), other: typeof body.other === "string" ? body.other : undefined },
              String(body.expected ?? ""),
            );
            return json({ ok: true, written });
          }
          case "/api/session/start": {
            const mode = body.mode === "continue" ? ["--continue"] : [];
            if (opts.sideChannel !== false) {
              const settings = JSON.stringify(hookSettings(`http://127.0.0.1:${server.port}/api/hook`));
              session.start([...opts.claude, "--settings", settings, ...mode], hookToken);
            } else session.start([...opts.claude, ...mode]);
            send({ type: "session", running: true });
            return json(status());
          }
          case "/api/plugin": {
            if (!opts.pluginUpdate) return json({ error: "Plugin updates are off (--no-plugin-update)." }, 400);
            await checkPlugin();
            return json({ ok: true, plugin });
          }
          case "/api/done":
            await session.typeLine("done");
            return json({ ok: true });
          case "/api/type": {
            const text = String(body.text ?? "").replace(/\r?\n/g, " ").trim();
            if (text === "") return json({ error: "Nothing to send." }, 400);
            await session.typeLine(text);
            return json({ ok: true });
          }
          case "/api/choose": {
            const p = session.prompt();
            const n = Number(body.n);
            if (p.kind !== "choice") return json({ error: "Claude Code is not showing a choice right now." }, 409);
            const target = p.options.findIndex((o) => o.n === n);
            const from = p.options.findIndex((o) => o.selected);
            if (target < 0 || from < 0) return json({ error: "That option is no longer on screen." }, 409);
            const key = target > from ? "\x1b[B" : "\x1b[A";
            for (let i = 0; i < Math.abs(target - from); i++) {
              session.write(key);
              await Bun.sleep(30);
            }
            await Bun.sleep(60);
            session.write("\r");
            return json({ ok: true });
          }
          default:
            return json({ error: "Not found" }, 404);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return json({ error: msg }, e instanceof AnswerConflict ? 409 : 500);
      }
    },
    websocket: {
      open(ws: WS) {
        clients.add(ws);
        ws.send(JSON.stringify({ type: "hello", session: status(), history: session.history() }));
        ws.send(JSON.stringify({ type: "prompt", prompt: session.prompt() }));
        if (plugin) ws.send(JSON.stringify({ type: "plugin", plugin }));
      },
      message(_ws: WS, raw) {
        let msg: { type?: string; data?: unknown; cols?: unknown; rows?: unknown };
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.type === "in" && typeof msg.data === "string") session.write(msg.data);
        if (msg.type === "resize") session.resize(Number(msg.cols), Number(msg.rows));
      },
      close(ws: WS) {
        clients.delete(ws);
      },
    },
  });

  function status() {
    const shown = session.command.filter((a, i, all) => a !== "--settings" && all[i - 1] !== "--settings");
    return { running: session.running, command: shown.join(" "), sideChannel: session.side.live, project: opts.project };
  }

  const url = `http://127.0.0.1:${server.port}/?t=${token}`;
  return { server, url, token, session };
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!existsSync(join(opts.project, "aidlc"))) {
      console.log(`No aidlc/ folder in ${opts.project} yet; the page will show it once AI-DLC creates one.`);
    }
    const { url } = startServer(opts);
    console.log(`AI-DLC web UI for ${opts.project}\nOpen: ${url}`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}
