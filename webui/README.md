# AI-DLC web UI

A local page for steering an AI-DLC run in Claude Code with the mouse. It shows
the decision graph of your record (questions, the requirements they shape, and
the review findings on them), a card for each question with its options, pros
and cons, and buttons for whatever Claude Code is waiting on. The real terminal
sits underneath, so you can always type yourself.

## Start it

```bash
cd webui && bun install          # once
bun src/main.ts --project /path/to/your/project
```

Open the link it prints (it carries a one-time token). Then press
**Start Claude Code** or **Continue last session**. The UI starts `claude` in
your project folder, the same as typing it in a terminal, with your normal
Claude Code settings and permission prompts.

Options: `--port 4777` (default), `--claude "claude --model opus"` to change the
command it starts.

## What each button does

| You do | The UI does | AI-DLC sees |
| --- | --- | --- |
| Pick an option on a question card | Writes `[Answer]: <letter>` under that question in the stage's questions file | The same edit you would make by hand |
| Green **Done** | Types `done` and Enter into Claude Code; after you picked answers in the page, it types `done` with the answers you picked ("user-stories Q6: A (…)"), because Claude Code takes an answer only with your word for it in chat | Your own turn |
| Green **Accept** on a Claude Code choice | Moves to the first option and presses Enter | Your own pick |
| Click an item in the graph | Focuses on it: what it links to in full colour, the next ring faded, a trail to walk back | Nothing |
| Click a line or a ⊗ | Explains the link and the file it comes from; for a contradiction, both sides and the ways to resolve it | Nothing |
| Click a way to resolve | Shows the exact reply and what it touches (for example an approved stage AI-DLC will reopen); **Send** types it. The reply also asks the reviewer to re-check the finding, because a fix alone leaves it open | Your own turn |
| **Looks correct** / **Request changes** (banner and summary card) | Shows when Claude Code asks you to confirm a stage summary. AI-DLC takes that confirmation only as your reply in chat, so the buttons type it; Request changes opens the change dialog | Your own turn |
| Questions asked in chat | When Claude Code's reply asks numbered questions that are in no file, the banner says so (and hides Done) and the right panel shows each one with the choices read from its "A, or B?" wording and a text box; **Send answers** types them all as one reply | Your own turn |
| Review findings | Coloured by severity: Critical thick dark red, Major red, Minor amber. A review that is still running (its verdict not recorded yet) is shown as soon as the reviewer writes it, marked as such on the card | Nothing |
| "Claude Code is talking about" chips | The findings, stories, requirements and questions named in Claude Code's latest reply; click one to focus it. With **Follow Claude** on, the graph focuses the first one each time Claude names something new | Nothing |
| **Change my answer to Qn** | Offered first when a finding names one of your answers, with what that answer says now: a clash that starts in an answer comes back at the next review if only the documents change, so Claude asks you how the answer should read, updates it, then the documents | Your own turn |
| **Re-check R-nn** (banner and finding card) | Shows after a fix is sent and stays until the reviewer's new review marks the finding fixed; asks the reviewer to look again. The ⊗ goes away once the finding is closed | Your own turn |
| Yellow **Change** | Picks the change option, then opens a list of open review findings and conflicts to tick, plus your own words; **Send** types it | Your own turn, with your words |

Nothing is sent on its own: `done` goes only when you press Done. The UI never
writes the audit trail, the state file or any artifact; the `[Answer]:` line is
its only file write, and it refuses when the file changed since the page showed
it.

## Pros and cons on every question

Turn on the `webui-decisions` plugin (`plugins/webui-decisions/`). Its team rule
asks the agent to give every option pros, cons and what it changes, with a
recommendation, and to keep a `<stage>-questions.decisions.json` file next to
each questions file. The cards and the red conflict lines in the graph come from
that file. Without it, cards show the questions file's own text.

The server installs and updates that plugin for you. At start it runs
`claude plugin list --json`; when the plugin is missing or older than this
checkout's, it builds it from `plugins/webui-decisions` (into the folder of its
existing marketplace, else `~/aidlc-plugins/webui-decisions`) and runs `claude
plugin marketplace add|update` and `claude plugin install|update`. The pill in
the top bar shows the result. The rules apply from the next Claude Code start.
`--no-plugin-update` turns this off.

## Listening to Claude Code

The sessions the page starts run with a few Claude Code hooks, passed with
`claude --settings` for that run only (nothing is written to your settings or
the project). They post to this server what Claude Code already knows:

| Hook | What the page takes from it |
|------|-----------------------------|
| `UserPromptSubmit` | You sent a message: the last question is cleared. |
| `PostToolUse` on Bash | An AI-DLC engine command's reply: the engine's own question and its choices. |
| `PreToolUse` / `PostToolUse` on AskUserQuestion | The question and option texts in Claude's picker, and that it was answered. |
| `Stop` | Claude's finished reply, the text the question cards and Follow Claude read. |

The hooks only listen. The server answers with an empty body, which changes
nothing in Claude Code. If the server cannot be reached, the hook fails at once
as a non-blocking error and Claude carries on. A `claude` you start yourself has
none of this. The screen is still read for Claude Code's own pickers, whether it
is busy, and as the fallback when no hook has spoken. `--no-side-channel` starts
sessions without the hooks.

## Safety

- Listens on 127.0.0.1 only and checks the host name, so other machines and
  rebinding tricks cannot reach it.
- Every API call and the terminal connection need the token from the start-up
  link, so another web page open in your browser cannot type into the session.
- The only file it writes is a questions file inside the record you picked.
- The hooks post to `/api/hook` with their own random token, handed to Claude
  Code through its environment.

## Limits

- Claude Code only for now.
- Claude's replies and the engine's questions come from the hooks above; whether
  a picker is open or Claude is busy is still read from the terminal screen. If
  that is read wrong, the buttons may be missing or stale; the terminal still
  works.
- If you stop the UI, Claude Code stops with it. Pick the conversation up again
  with **Continue last session**, or `claude --continue` in a normal terminal.

## Tests

```bash
cd webui && bun test tests
```

The tests use a made-up sample record (`tests/fixtures/sample/`) and a stand-in
for Claude Code (`tests/fixtures/fake-claude.ts`). To try the page without
Claude Code:

```bash
cp -r tests/fixtures/sample /tmp/demo
bun src/main.ts --project /tmp/demo --claude "bun $PWD/tests/fixtures/fake-claude.ts"
```
