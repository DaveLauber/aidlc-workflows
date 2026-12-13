# webui-decisions

A rules-only AI-DLC plugin. It adds one team rule: every question the agent asks
gives each option in plain words with pros, cons, what it changes and a
recommendation, says why it is asked now, names any earlier answer it
contradicts, and puts decisions from review findings into the questions file
instead of chat only. The agent also keeps `<stage>-questions.decisions.json`
next to each questions file, which the AI-DLC web UI (`webui/`) reads for its
question cards and conflict lines.

It changes no stage and no engine behaviour; with the plugin off, nothing of it
remains.
