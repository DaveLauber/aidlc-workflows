// One Claude Code session in a pseudo-terminal the server owns. The browser
// shows the same terminal; a headless copy of the screen lets the server see
// which prompt the session is waiting on.
import { Terminal } from "@xterm/headless";
import { detectPrompt, type Prompt, scrolledBack } from "./prompt.ts";
import { HOOK_TOKEN_ENV, SideChannel } from "./side.ts";

const REPLAY_LIMIT = 2 * 1024 * 1024;

export interface SessionEvents {
  output(data: string): void;
  prompt(p: Prompt): void;
  exit(code: number | null): void;
}

export class Session {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private screen: Terminal;
  private replay: string[] = [];
  private replayBytes = 0;
  private lastPrompt = "";
  private lastSeen: Prompt | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private decoder = new TextDecoder();
  readonly side = new SideChannel();
  cols = 120;
  rows = 36;
  running = false;
  command: string[] = [];

  constructor(
    private cwd: string,
    private on: SessionEvents,
  ) {
    this.screen = new Terminal({ cols: this.cols, rows: this.rows, scrollback: 200, allowProposedApi: true });
  }

  // hookToken: the side channel's secret, given to Claude Code's hooks through
  // the environment; the command carries the hook settings.
  start(command: string[], hookToken?: string): void {
    if (this.running) return;
    this.command = command;
    this.lastSeen = null;
    this.side.reset();
    this.replay = [];
    this.replayBytes = 0;
    this.screen.reset();
    this.proc = Bun.spawn(command, {
      cwd: this.cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        ...(hookToken ? { [HOOK_TOKEN_ENV]: hookToken } : {}),
      },
      terminal: {
        cols: this.cols,
        rows: this.rows,
        data: (_t, bytes) => this.onData(this.decoder.decode(bytes, { stream: true })),
      },
    });
    this.running = true;
    void this.proc.exited.then((code) => {
      this.running = false;
      this.proc = null;
      this.on.exit(code);
      this.publishPrompt();
    });
  }

  private onData(text: string): void {
    this.replay.push(text);
    this.replayBytes += text.length;
    while (this.replayBytes > REPLAY_LIMIT && this.replay.length > 1) {
      this.replayBytes -= this.replay.shift()?.length ?? 0;
    }
    this.screen.write(text);
    this.on.output(text);
    this.schedule();
  }

  history(): string {
    return this.replay.join("");
  }

  screenLines(): string[] {
    const buf = this.screen.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < this.screen.rows; y++) {
      lines.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? "");
    }
    return lines;
  }

  prompt(): Prompt {
    if (!this.running) return { kind: "none" };
    const lines = this.screenLines();
    // Scrolled back, Claude Code redraws an older part of the conversation:
    // what it waits for has not changed, so the last reading stands.
    if (scrolledBack(lines) && this.lastSeen) return this.lastSeen;
    return detectPrompt(lines, this.side.snapshot());
  }

  // One event from Claude Code's hooks.
  hook(event: Record<string, unknown>): void {
    if (!this.running) return;
    if (this.side.handle(event)) this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.publishPrompt(), 250);
  }

  private publishPrompt(): void {
    const p = this.prompt();
    this.lastSeen = p;
    const key = JSON.stringify(p);
    if (key === this.lastPrompt) return;
    this.lastPrompt = key;
    this.on.prompt(p);
  }

  write(data: string): void {
    this.proc?.terminal?.write(data);
  }

  // Types a line the way a person does: the words, a short pause so the TUI
  // does not read it as a paste, then Enter.
  async typeLine(text: string): Promise<void> {
    if (!this.running) throw new Error("No session is running.");
    if (text !== "") this.write(text);
    await Bun.sleep(80);
    this.write("\r");
  }

  resize(cols: number, rows: number): void {
    if (cols < 20 || rows < 5 || cols > 500 || rows > 200) return;
    this.cols = cols;
    this.rows = rows;
    this.screen.resize(cols, rows);
    this.proc?.terminal?.resize(cols, rows);
  }

  stop(): void {
    this.proc?.kill();
  }
}
