// Keeps the webui-decisions plugin in Claude Code at the version in this
// checkout: builds it from plugins/webui-decisions and installs or updates it
// with Claude Code's own `claude plugin` commands. It runs before the person
// starts Claude Code from the page, because AI-DLC merges the plugin's rules
// into the project when a session starts.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PLUGIN = "webui-decisions";
const PLUGIN_ID = `${PLUGIN}@${PLUGIN}`;

export interface PluginStatus {
  state: "current" | "updated" | "installed" | "failed" | "off";
  version: string;
  note: string;
}

export interface RunResult {
  code: number;
  out: string;
}
export type Runner = (cmd: string[], cwd: string) => Promise<RunResult>;

export const runCommand: Runner = async (cmd, cwd) => {
  try {
    const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out: `${out}\n${err}` };
  } catch (e) {
    return { code: 127, out: String(e) };
  }
};

// `--json` output ends with one JSON value; anything a command prints before it is skipped.
function lastJson(out: string): unknown {
  const lines = out.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const tail = lines.slice(i).join("\n").trim();
    if (!/^[[{]/.test(tail)) continue;
    try {
      return JSON.parse(tail);
    } catch {}
  }
  return null;
}

export async function ensurePlugin(opts: { repo: string; claude: string[]; run?: Runner }): Promise<PluginStatus> {
  const run = opts.run ?? runCommand;
  const pluginRoot = join(opts.repo, "plugins", PLUGIN);
  const manifest = join(pluginRoot, ".aidlc-plugin", "plugin.json");
  if (!existsSync(manifest)) return { state: "off", version: "", note: "This checkout has no webui-decisions plugin." };
  const version = String((JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version ?? "");
  const claude = (...args: string[]) => run([...opts.claude, "plugin", ...args], opts.repo);
  const fail = (step: string, r: RunResult): PluginStatus => {
    const lines = r.out.trim().split(/\r?\n/);
    // A command's own error lines say more than its last lines, which are often warnings.
    const errors = lines.filter((l) => /^\s*(error|fix:)/i.test(l) || /\berror\b/i.test(l));
    return { state: "failed", version, note: `Could not ${step}: ${(errors.length ? errors : lines.slice(-3)).join(" ")}`.slice(0, 600) };
  };

  const listed = await claude("list", "--json");
  if (listed.code !== 0) return fail("read Claude Code's plugins", listed);
  const installs = (lastJson(listed.out) as { id?: string; version?: string; folderVersion?: string }[] | null) ?? [];
  const mine = installs.find((p) => p.id === PLUGIN_ID || p.id?.startsWith(`${PLUGIN}@`));
  if (mine && (mine.version === version || mine.folderVersion === version)) return { state: "current", version, note: `webui-decisions ${version} is installed.` };

  const markets = await claude("marketplace", "list", "--json");
  const market = ((lastJson(markets.out) as { name?: string; path?: string }[] | null) ?? []).find((m) => m.name === PLUGIN);
  const outDir = market?.path ?? join(homedir(), "aidlc-plugins", PLUGIN);

  // The installed `aidlc` CLI carries the build's data files; a plain checkout
  // has them only after `bun scripts/package.ts`, so the checkout's tool is the fallback.
  let built = await run(["aidlc", "plugin", "build", "claude", outDir, "--plugin-root", pluginRoot], opts.repo);
  if (built.code === 127 || (built.code !== 0 && /not found|ENOENT/i.test(built.out))) {
    built = await run(["bun", join(opts.repo, "core", "tools", "aidlc-plugin-build.ts"), pluginRoot, "claude", outDir], opts.repo);
  }
  if (built.code !== 0) return fail("build the plugin", built);

  const refreshed = market ? await claude("marketplace", "update", PLUGIN) : await claude("marketplace", "add", outDir);
  if (refreshed.code !== 0) return fail(market ? "refresh its marketplace" : "add its marketplace", refreshed);
  const done = mine ? await claude("update", mine.id ?? PLUGIN_ID) : await claude("install", PLUGIN_ID);
  if (done.code !== 0) return fail(mine ? "update the plugin" : "install the plugin", done);

  const from = mine?.version ? ` from ${mine.version}` : "";
  return mine
    ? { state: "updated", version, note: `Updated webui-decisions${from} to ${version}. Its rules apply from the next Claude Code start.` }
    : { state: "installed", version, note: `Installed webui-decisions ${version}. Its rules apply from the next Claude Code start.` };
}
