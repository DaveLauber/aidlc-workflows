// The side channel: Claude Code hooks that the web UI switches on only for the
// sessions it starts. They post what Claude Code already knows (the person's
// message, the engine's replies to Claude's commands, the questions Claude puts
// in a picker, and Claude's finished reply) to this server. The hooks only
// listen: the server answers with an empty body, which changes nothing, and a
// hook that cannot reach the server is a non-blocking error, so Claude carries on.

export const HOOK_TOKEN_ENV = "AIDLC_WEBUI_HOOK_TOKEN";

// Settings passed with `claude --settings`, for this one run only.
export function hookSettings(url: string): Record<string, unknown> {
  const hook = {
    type: "http",
    url,
    timeout: 3,
    headers: { "X-Webui-Hook": `$${HOOK_TOKEN_ENV}` },
    allowedEnvVars: [HOOK_TOKEN_ENV],
  };
  return {
    hooks: {
      UserPromptSubmit: [{ hooks: [hook] }],
      PreToolUse: [{ matcher: "AskUserQuestion", hooks: [hook] }],
      PostToolUse: [{ matcher: "Bash|AskUserQuestion", hooks: [hook] }],
      Stop: [{ hooks: [hook] }],
    },
  };
}

// A question the AI-DLC engine handed Claude to ask, with its choices as the
// person sees them.
export interface EngineAsk {
  question: string;
  questionId?: string;
  choices: { label: string; detail?: string }[];
}

// A question Claude put in Claude Code's own picker.
export interface PickerAsk {
  question: string;
  options: { label: string; description?: string }[];
}

export interface SideView {
  // Claude's finished reply in this turn; undefined until it has finished one.
  reply?: string;
  engine?: EngineAsk;
  pickers: PickerAsk[];
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

// The directive JSON an engine command printed: the whole output, or the last
// line that starts a JSON object (a refusal ends with its ask JSON).
export function directiveOf(stdout: string): Record<string, unknown> | undefined {
  const text = stdout.trim();
  const tryParse = (s: string) => {
    try {
      return obj(JSON.parse(s));
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(text);
  if (whole) return whole;
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!(lines[i] ?? "").startsWith("{")) continue;
    const d = tryParse(lines.slice(i).join("\n"));
    if (d) return d;
  }
  return undefined;
}

const ENGINE_COMMAND = /\borchestrate\b|aidlc-orchestrate\.ts/;

export function engineAskOf(command: string, stdout: string): EngineAsk | null | undefined {
  if (!ENGINE_COMMAND.test(command)) return undefined;
  const d = directiveOf(stdout);
  if (!d || typeof d.kind !== "string") return undefined;
  // Any other step replaces the question: the engine has moved on.
  if (d.kind !== "ask" || d.agent_work === true) return null;
  const choices = Array.isArray(d.choices)
    ? d.choices.map(obj).flatMap((c) => (c && str(c.label) ? [{ label: str(c.label) as string, ...(str(c.detail) ? { detail: str(c.detail) } : {}) }] : []))
    : [];
  const question = str(d.question);
  if (!question) return null;
  return { question, ...(str(d.question_id) ? { questionId: str(d.question_id) } : {}), choices };
}

export function pickersOf(input: unknown): PickerAsk[] {
  const qs = obj(input)?.questions;
  if (!Array.isArray(qs)) return [];
  return qs.map(obj).flatMap((q) => {
    const question = str(q?.question);
    if (!question || !Array.isArray(q?.options)) return [];
    const options = q.options.map(obj).flatMap((o) => (o && str(o.label) ? [{ label: str(o.label) as string, ...(str(o.description) ? { description: str(o.description) } : {}) }] : []));
    return [{ question, options }];
  });
}

export class SideChannel {
  private view: SideView = { pickers: [] };
  // True once any hook has arrived: the session runs with the side channel.
  live = false;

  reset(): void {
    this.view = { pickers: [] };
    this.live = false;
  }

  snapshot(): SideView | undefined {
    return this.live ? this.view : undefined;
  }

  // Returns true when what the page shows may have changed.
  handle(event: Record<string, unknown>): boolean {
    // A subagent's own tools and turns are not the conversation with the person.
    if (event.agent_id !== undefined) return false;
    this.live = true;
    switch (event.hook_event_name) {
      case "UserPromptSubmit":
        this.view = { pickers: [] };
        return true;
      case "PreToolUse":
        if (event.tool_name === "AskUserQuestion") {
          this.view.pickers = pickersOf(event.tool_input);
          return true;
        }
        return false;
      case "PostToolUse": {
        if (event.tool_name === "AskUserQuestion") {
          this.view.pickers = [];
          return true;
        }
        if (event.tool_name !== "Bash") return false;
        const command = str(obj(event.tool_input)?.command) ?? "";
        const response = event.tool_response;
        const stdout = str(response) ?? str(obj(response)?.stdout) ?? "";
        const ask = engineAskOf(command, stdout);
        if (ask === undefined) return false;
        if (ask === null) delete this.view.engine;
        else this.view.engine = ask;
        return true;
      }
      case "Stop": {
        const reply = str(event.last_assistant_message);
        if (reply === undefined) return false;
        this.view.reply = reply;
        return true;
      }
      default:
        return false;
    }
  }
}
