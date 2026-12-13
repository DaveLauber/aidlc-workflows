// Checks that the webui-decisions plugin is installed or updated with the right `claude plugin` commands.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensurePlugin, type Runner } from "../src/plugin.ts";

const repo = join(import.meta.dir, "..", "..");
const version = JSON.parse(readFileSync(join(repo, "plugins/webui-decisions/.aidlc-plugin/plugin.json"), "utf8")).version;

function fake(installed: unknown[], markets: unknown[], fail?: string): { run: Runner; calls: string[] } {
  const calls: string[] = [];
  const run: Runner = async (cmd) => {
    const c = cmd.join(" ");
    calls.push(c);
    if (fail && c.includes(fail)) return { code: 1, out: "boom" };
    if (c.endsWith("plugin list --json")) return { code: 0, out: `warming up\n${JSON.stringify(installed)}` };
    if (c.endsWith("marketplace list --json")) return { code: 0, out: JSON.stringify(markets) };
    return { code: 0, out: "ok" };
  };
  return { run, calls };
}

test("an installed plugin at this checkout's version is left alone", async () => {
  const f = fake([{ id: "webui-decisions@webui-decisions", version }], []);
  const s = await ensurePlugin({ repo, claude: ["claude"], run: f.run });
  expect(s.state).toBe("current");
  expect(f.calls).toEqual(["claude plugin list --json"]);
});

test("an older install is rebuilt in its marketplace folder and updated", async () => {
  const f = fake([{ id: "webui-decisions@webui-decisions", version: "0.0.1" }], [{ name: "webui-decisions", path: "/home/x/aidlc-plugins/webui-decisions" }]);
  const s = await ensurePlugin({ repo, claude: ["claude"], run: f.run });
  expect(s.state).toBe("updated");
  expect(s.note).toContain("from 0.0.1");
  expect(f.calls.slice(2)).toEqual([
    `aidlc plugin build claude /home/x/aidlc-plugins/webui-decisions --plugin-root ${join(repo, "plugins/webui-decisions")}`,
    "claude plugin marketplace update webui-decisions",
    "claude plugin update webui-decisions@webui-decisions",
  ]);
});

test("a missing plugin is built, its marketplace added and the plugin installed", async () => {
  const f = fake([], []);
  const s = await ensurePlugin({ repo, claude: ["claude"], run: f.run });
  expect(s.state).toBe("installed");
  expect(f.calls.at(-2)).toMatch(/^claude plugin marketplace add .*aidlc-plugins\/webui-decisions$/);
  expect(f.calls.at(-1)).toBe("claude plugin install webui-decisions@webui-decisions");
});

test("a failing step is reported, and nothing after it runs", async () => {
  const f = fake([{ id: "webui-decisions@webui-decisions", version: "0.0.1" }], [{ name: "webui-decisions", path: "/p" }], "plugin build");
  const s = await ensurePlugin({ repo, claude: ["claude"], run: f.run });
  expect(s).toMatchObject({ state: "failed" });
  expect(s.note).toContain("build the plugin");
  expect(f.calls.some((c) => c.includes("plugin update"))).toBe(false);
});

test("without the aidlc command, the checkout's build tool is used, and its error line is reported", async () => {
  const calls: string[] = [];
  const run: Runner = async (cmd) => {
    const c = cmd.join(" ");
    calls.push(c);
    if (c.startsWith("aidlc ")) return { code: 127, out: "ENOENT" };
    if (c.includes("aidlc-plugin-build.ts")) return { code: 1, out: "Plugin build: FAILED\nERROR tools/data/plugin-targets.json [build-emission]: missing\nWARNING hooks/compose.ts: absent\nErrors: 1; warnings: 1" };
    if (c.endsWith("plugin list --json")) return { code: 0, out: "[]" };
    return { code: 0, out: "[]" };
  };
  const s = await ensurePlugin({ repo, claude: ["claude"], run });
  expect(calls.some((c) => c.includes("aidlc-plugin-build.ts"))).toBe(true);
  expect(s.note).toContain("plugin-targets.json");
  expect(s.note).not.toContain("WARNING");
});
