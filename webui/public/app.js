// AI-DLC web UI, browser side. Plain DOM, no build step.


const token = new URLSearchParams(location.search).get("t") || "";
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
  return n;
};
const SVG = "http://www.w3.org/2000/svg";
const sv = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

let record = null;
let prompt = { kind: "none" };
let session = { running: false };
let picked = null; // {space, dir}
let viewStage = null; // stage slug shown in the graph
let selected = null; // {type, id, stage}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-webui-token": token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
}

// ---------- record ----------
async function loadRecord() {
  const q = picked ? `?space=${encodeURIComponent(picked.space)}&dir=${encodeURIComponent(picked.dir)}` : "";
  try {
    record = await api(`/api/record${q}`);
  } catch (e) {
    toast(e.message);
    return;
  }
  session = record.session || session;
  if (!viewStage || !record.stages.some((s) => s.slug === viewStage)) viewStage = record.current || record.stages.find((s) => s.questions.length)?.slug || null;
  renderAll();
}

function stageBySlug(slug) {
  return record?.stages.find((s) => s.slug === slug) || null;
}
function currentStage() {
  return stageBySlug(record?.current);
}

// "requirements:Q10" names a stage by the first word of its slug.
function resolveSource(src) {
  const m = /^([a-z-]+):(Q\d+)$/.exec(src);
  if (!m || !record) return null;
  const stage = record.stages.find((s) => s.slug === m[1] || s.slug.startsWith(`${m[1]}-`) || s.slug.split("-")[0] === m[1]);
  return stage ? { stage: stage.slug, q: m[2] } : null;
}

function renderAll() {
  renderBar();
  renderStages();
  renderGraph();
  renderLog();
  renderCard();
  renderBanner();
}

function renderBar() {
  const sel = $("intent");
  sel.replaceChildren();
  if (!record || record.intents.length === 0) {
    sel.append(el("option", {}, "No AI-DLC work yet"));
    sel.disabled = true;
  } else {
    sel.disabled = false;
    for (const i of record.intents) {
      const o = el("option", { value: `${i.space}/${i.dir}` }, `${i.dir}${i.space === "default" ? "" : ` (${i.space})`}`);
      if (record.intent && i.space === record.intent.space && i.dir === record.intent.dir) o.selected = true;
      sel.append(o);
    }
  }
  const st = currentStage();
  $("where").textContent = record?.intent ? `${record.scope ? `scope ${record.scope} · ` : ""}${st ? `now at ${st.slug}` : "no stage running"}` : "";
  const pill = $("sess");
  pill.textContent = session.running ? "Claude Code running" : "no session";
  pill.className = `pill${session.running ? " on" : ""}`;
  $("startNew").hidden = session.running;
  $("startCont").hidden = session.running;
}

function renderStages() {
  const nav = $("stages");
  nav.replaceChildren();
  if (!record) return;
  let phase = "";
  for (const s of record.stages) {
    if (s.phase !== phase) {
      phase = s.phase;
      nav.append(el("div", { class: "phase" }, phase));
    }
    const open = s.questions.filter((q) => !q.answered).length;
    const count = s.questions.length ? el("span", { class: `count${open ? " open" : ""}` }, open ? `${open} open` : `${s.questions.length}`) : null;
    nav.append(
      el(
        "button",
        { class: s.status, "aria-current": s.slug === viewStage ? "true" : "false", title: `${s.number} ${s.slug} (${s.status})`, onclick: () => { viewStage = s.slug; selected = null; renderAll(); } },
        el("span", { class: "dot" }),
        el("span", {}, s.slug),
        count,
      ),
    );
  }
}

// ---------- graph ----------
// Columns: this stage's questions | requirements they feed | review findings on those requirements.
// Earlier answers that the same requirements rest on join the first column.
function graphModel() {
  const stage = stageBySlug(viewStage);
  if (!stage) return null;
  const qNodes = new Map();
  const addQ = (st, q) => {
    const key = `${st.slug}:${q.id}`;
    if (!qNodes.has(key)) qNodes.set(key, { key, stage: st.slug, q, own: st.slug === stage.slug });
    return key;
  };
  for (const q of stage.questions) addQ(stage, q);
  const reqs = [];
  const edges = [];
  for (const r of record.requirements) {
    const hits = r.sources.map(resolveSource).filter(Boolean);
    if (!hits.some((h) => h.stage === stage.slug) && r.stage !== stage.slug) continue;
    reqs.push(r);
    for (const h of hits) {
      const st = stageBySlug(h.stage);
      const q = st?.questions.find((x) => x.id === h.q);
      if (!q) continue;
      edges.push({ from: addQ(st, q), to: `req:${r.id}` });
    }
  }
  const reqIds = new Set(reqs.map((r) => r.id));
  const finds = record.findings.filter((f) => f.stage === stage.slug || f.refs.some((x) => reqIds.has(x)));
  for (const f of finds) {
    for (const ref of f.refs) {
      if (reqIds.has(ref)) edges.push({ from: `req:${ref}`, to: `find:${f.stage}:${f.id}` });
      else if (/^Q\d+$/.test(ref) && qNodes.has(`${f.stage}:${ref}`)) edges.push({ from: `${f.stage}:${ref}`, to: `find:${f.stage}:${f.id}` });
    }
  }
  const bad = [];
  for (const n of qNodes.values()) {
    for (const c of liveConflicts(n.q)) {
      const h = resolveSource(c.with);
      if (!h) continue;
      const st = stageBySlug(h.stage);
      const q = st?.questions.find((x) => x.id === h.q);
      if (q) bad.push({ from: n.key, to: addQ(st, q), note: c.note });
    }
  }
  const qs = [...qNodes.values()].sort((a, b) => (a.own === b.own ? 0 : a.own ? -1 : 1));
  return { stage, qs, reqs, finds, edges, bad };
}

function renderGraph() {
  const svg = $("graph");
  svg.replaceChildren();
  svg.classList.remove("dim");
  const m = record && graphModel();
  if (!m) {
    svg.setAttribute("width", 600);
    svg.setAttribute("height", 80);
    const t = sv("text", { x: 20, y: 40 });
    t.textContent = record?.intent ? "Pick a stage on the left." : "No AI-DLC record in this project yet. Start Claude Code and run /aidlc.";
    svg.append(t);
    return;
  }
  const W = [280, 110, 270];
  const X = [16, 16 + W[0] + 50, 16 + W[0] + 50 + W[1] + 50];
  const H = 30;
  const GAP = 8;
  const top = 34;
  const pos = new Map();
  const col = (items, c, label) => {
    const head = sv("text", { x: X[c], y: 20, class: "head" });
    head.textContent = label;
    svg.append(head);
    items.forEach((it, i) => {
      pos.set(it.key, { x: X[c], y: top + i * (H + GAP), w: W[c], it });
    });
  };
  col(m.qs.map((n) => ({ key: n.key, kind: "q", n })), 0, `QUESTIONS · ${m.stage.slug}`);
  col(m.reqs.map((r) => ({ key: `req:${r.id}`, kind: "r", r })), 1, "REQUIREMENTS");
  col(m.finds.map((f) => ({ key: `find:${f.stage}:${f.id}`, kind: "f", f })), 2, "REVIEW FINDINGS");
  const rows = Math.max(m.qs.length, m.reqs.length, m.finds.length, 1);
  svg.setAttribute("width", X[2] + W[2] + 20);
  svg.setAttribute("height", top + rows * (H + GAP) + 10);

  const edgeEls = [];
  const line = (a, b, cls, title) => {
    const p = pos.get(a);
    const q = pos.get(b);
    if (!p || !q) return;
    let d;
    if (p.x === q.x) {
      const x = p.x + p.w;
      d = `M${x} ${p.y + H / 2} C${x + 40} ${p.y + H / 2} ${x + 40} ${q.y + H / 2} ${x} ${q.y + H / 2}`;
    } else {
      const x1 = p.x + p.w;
      const x2 = q.x;
      const mx = (x1 + x2) / 2;
      d = `M${x1} ${p.y + H / 2} C${mx} ${p.y + H / 2} ${mx} ${q.y + H / 2} ${x2} ${q.y + H / 2}`;
    }
    const path = sv("path", { d, class: `edge ${cls}` });
    if (title) {
      const t = sv("title");
      t.textContent = title;
      path.append(t);
    }
    path.dataset.a = a;
    path.dataset.b = b;
    svg.append(path);
    edgeEls.push(path);
  };
  for (const e of m.edges) line(e.from, e.to, "");
  for (const e of m.bad) line(e.from, e.to, "bad", e.note);

  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  for (const [key, p] of pos) {
    const it = p.it;
    let cls = "node";
    let label = "";
    if (it.kind === "q") {
      const q = it.n.q;
      cls += ` q ${q.answered ? "answered" : "open"}`;
      const ans = q.answered ? (q.chosen ? ` → ${q.chosen}` : " → answered") : " · open";
      const pre = it.n.own ? "" : `${it.n.stage.split("-")[0]} `;
      label = `${pre}${q.id}${ans}  ${q.title}`;
    } else if (it.kind === "r") {
      cls += " r";
      label = it.r.id;
    } else {
      cls += ` f ${it.f.severity}`;
      label = `${it.f.id} ${it.f.severity}: ${it.f.finding}`;
    }
    const g = sv("g", { class: cls, transform: `translate(${p.x},${p.y})`, tabindex: "0" });
    g.dataset.key = key;
    g.append(sv("rect", { width: p.w, height: H }));
    const t = sv("text", { x: 9, y: 19 });
    t.textContent = clip(label, Math.floor(p.w / 6.6));
    g.append(t);
    const tip = sv("title");
    tip.textContent = label;
    g.append(tip);
    const isSel = selected && selKey(selected) === key;
    if (isSel) g.classList.add("sel");
    g.addEventListener("click", () => {
      if (it.kind === "q") selected = { type: "q", stage: it.n.stage, id: it.n.q.id };
      else if (it.kind === "r") selected = { type: "r", id: it.r.id };
      else selected = { type: "f", stage: it.f.stage, id: it.f.id };
      renderGraph();
      renderCard();
    });
    g.addEventListener("keydown", (ev) => { if (ev.key === "Enter") g.dispatchEvent(new Event("click")); });
    g.addEventListener("mouseenter", () => highlight(svg, edgeEls, key));
    g.addEventListener("mouseleave", () => highlight(svg, edgeEls, selected ? selKey(selected) : null));
    svg.append(g);
  }
  highlight(svg, edgeEls, selected ? selKey(selected) : null);
}

function selKey(s) {
  return s.type === "q" ? `${s.stage}:${s.id}` : s.type === "r" ? `req:${s.id}` : `find:${s.stage}:${s.id}`;
}

function highlight(svg, edges, key) {
  for (const e of edges) e.classList.remove("hot");
  for (const n of svg.querySelectorAll(".node")) n.classList.remove("lit");
  if (!key) {
    svg.classList.remove("dim");
    return;
  }
  svg.classList.add("dim");
  const lit = new Set([key]);
  // Two hops either way, so a question lights its requirements and their findings.
  for (let round = 0; round < 2; round++) {
    for (const e of edges) {
      if (lit.has(e.dataset.a) || lit.has(e.dataset.b)) {
        e.classList.add("hot");
        lit.add(e.dataset.a);
        lit.add(e.dataset.b);
      }
    }
  }
  if (lit.size === 1) svg.classList.remove("dim");
  for (const n of svg.querySelectorAll(".node")) if (lit.has(n.dataset.key)) n.classList.add("lit");
}

// A conflict tied to one option counts while that option is chosen, or before any answer.
function liveConflicts(q) {
  return (q.detail?.conflicts || []).filter((c) => !c.option || !q.answered || q.chosen === c.option);
}

// ---------- log ----------
function renderLog() {
  const ol = $("log");
  ol.replaceChildren();
  if (!record) return;
  for (const e of record.log) {
    const t = new Date(e.time);
    ol.append(el("li", {}, el("time", { datetime: e.time }, t.toLocaleString()), e.stage ? el("span", { class: "stage" }, e.stage) : null, e.text));
  }
}

// ---------- card ----------
function renderCard() {
  const card = $("card");
  card.replaceChildren();
  if (!record || !selected) {
    const st = stageBySlug(viewStage);
    const firstOpen = st?.questions.find((q) => !q.answered);
    if (firstOpen) {
      selected = { type: "q", stage: st.slug, id: firstOpen.id };
    } else {
      card.append(el("p", { class: "quiet" }, "Click a question, requirement or finding to see its details."));
      return;
    }
  }
  if (selected.type === "q") return questionCard(card);
  if (selected.type === "r") return requirementCard(card);
  return findingCard(card);
}

function questionCard(card) {
  const st = stageBySlug(selected.stage);
  const q = st?.questions.find((x) => x.id === selected.id);
  if (!q) return card.append(el("p", { class: "quiet" }, "This question is no longer in the file."));
  const d = q.detail || {};
  const put = (...kids) => card.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  put(
    el("div", { class: "tag" }, `${st.slug} · ${q.id}${q.tag ? ` · ${q.tag}` : ""}`),
    el("h2", {}, q.title),
    q.context ? el("p", { class: "ctx" }, q.context) : null,
    d.why_now ? el("div", { class: "box why" }, el("strong", {}, "Why this is asked now: "), d.why_now) : null,
  );
  for (const c of liveConflicts(q)) put(el("div", { class: "box bad" }, el("strong", {}, `${c.option ? `Option ${c.option} c` : "C"}onflicts with ${c.with}: `), c.note));
  const canWrite = st.questionsFile && st.status !== "done";
  for (const o of q.options) {
    const od = d.options?.[o.key] || {};
    const rec = d.recommendation === o.key;
    const chosen = q.chosen === o.key;
    const list = [
      ...(od.pros || []).map((x) => el("li", { class: "pro" }, x)),
      ...(od.cons || []).map((x) => el("li", { class: "con" }, x)),
      ...(od.changes || []).map((x) => el("li", { class: "chg" }, x)),
    ];
    let other = null;
    if (o.key === "X") other = el("input", { placeholder: "Your own words", value: chosen ? q.answer.replace(/^X[.:)]?\s*/, "") : "" });
    const pick = canWrite
      ? el("button", { class: "btn pick", onclick: () => answer(st, q, o.key, other ? other.value : undefined) }, chosen ? "Chosen" : q.answered ? "Change to this" : "Choose")
      : null;
    if (pick && chosen && o.key !== "X") pick.disabled = true;
    card.append(
      el(
        "div",
        { class: `opt${chosen ? " chosen" : ""}${rec ? " rec" : ""}` },
        el("div", { class: "top" }, el("span", { class: "key" }, o.key === o.text ? "•" : o.key), el("span", { class: "txt" }, o.text), el("span", { class: "badges" }, rec ? el("span", { class: "b-rec" }, "recommended") : null, chosen ? el("span", { class: "b-chosen" }, "your answer") : null)),
        od.summary ? el("div", { class: "quiet", style: "margin-left:26px" }, od.summary) : null,
        list.length ? el("ul", {}, list) : null,
        other,
        pick,
      ),
    );
  }
  if (q.answered && !q.chosen) put(el("div", { class: "box why" }, el("strong", {}, "Your answer: "), q.answer));
  if (!q.detail && q.options.length && q.id !== "Summary") {
    put(el("div", { class: "box note" }, "No pros and cons were written for this question. With the webui-decisions plugin on, the agent writes them next to every questions file."));
  }
  if (!canWrite && st.status === "done") put(el("p", { class: "quiet" }, "This stage is approved. To change an answer, ask Claude Code to go back to it."));
  const reqs = record.requirements.filter((r) => r.sources.some((s) => { const h = resolveSource(s); return h && h.stage === st.slug && h.q === q.id; }));
  if (reqs.length) {
    put(el("p", {}, el("strong", {}, "Shapes: "), ...reqs.map((r, i) => [i ? ", " : "", el("button", { class: "linkish", onclick: () => { selected = { type: "r", id: r.id }; renderGraph(); renderCard(); } }, r.id)])));
  }
}

function requirementCard(card) {
  const r = record.requirements.find((x) => x.id === selected.id);
  if (!r) return;
  card.append(el("div", { class: "tag" }, `requirement · ${r.stage}`), el("h2", {}, r.id), el("p", { class: "quiet" }, "Rests on these answers:"));
  for (const s of r.sources) {
    const h = resolveSource(s);
    const q = h && stageBySlug(h.stage)?.questions.find((x) => x.id === h.q);
    card.append(el("div", {}, q ? el("button", { class: "linkish", onclick: () => { selected = { type: "q", stage: h.stage, id: h.q }; renderGraph(); renderCard(); } }, `${h.stage} ${q.id}: ${q.title}`) : s, q ? el("span", { class: "quiet" }, ` → ${q.answer || "open"}`) : null));
  }
  const fs = record.findings.filter((f) => f.refs.includes(r.id));
  if (fs.length) card.append(el("p", {}, el("strong", {}, "Review findings: ")), ...fs.map((f) => el("div", {}, el("button", { class: "linkish", onclick: () => { selected = { type: "f", stage: f.stage, id: f.id }; renderGraph(); renderCard(); } }, `${f.id}`), " ", el("span", { class: `sev ${f.severity}` }, f.severity), ` ${f.finding.slice(0, 120)}…`)));
}

function findingCard(card) {
  const f = record.findings.find((x) => x.stage === selected.stage && x.id === selected.id);
  if (!f) return;
  card.append(
    el("div", { class: "tag" }, `review finding · ${f.stage} · ${f.status}`),
    el("h2", {}, f.id, " ", el("span", { class: `sev ${f.severity}` }, f.severity)),
    el("p", {}, f.finding),
    el("div", { class: "box why" }, el("strong", {}, "Required action: "), f.action),
    el("p", { class: "quiet" }, f.location),
  );
  if (session.running) {
    card.append(el("button", { class: "btn change", onclick: () => openChange([`Please address ${f.id}: ${f.action}`]) }, "Ask Claude Code to fix this"));
  }
}

async function answer(st, q, key, other) {
  try {
    const res = await api("/api/answer", { ...(record.intent ? { space: record.intent.space, dir: record.intent.dir } : {}), file: st.questionsFile, question: q.id, key, other, expected: q.answer });
    toast(`${q.id}: wrote "${res.written}" into the questions file.`);
    // Move on to the next open question of the same stage.
    await loadRecord();
    const next = stageBySlug(st.slug)?.questions.find((x) => !x.answered);
    if (next) { selected = { type: "q", stage: st.slug, id: next.id }; renderGraph(); renderCard(); }
  } catch (e) {
    toast(e.message);
    await loadRecord();
  }
}

// ---------- banner: what Claude Code waits for ----------
function renderBanner() {
  const b = $("banner");
  b.replaceChildren();
  b.hidden = true;
  if (!session.running) return;
  const st = currentStage();
  if (prompt.kind === "choice") {
    b.hidden = false;
    b.append(el("span", { class: "msg" }, el("strong", {}, "Claude Code asks: "), prompt.question || "Pick an option"));
    prompt.options.forEach((o, i) => {
      const isChange = /request changes|change|revise|edit|no\b/i.test(o.label);
      const cls = i === 0 ? "btn accept" : isChange ? "btn change" : "btn";
      const text = i === 0 ? `Accept: ${o.label}` : isChange ? `Change: ${o.label}` : o.label;
      b.append(el("button", { class: cls, onclick: () => choose(o, isChange && i !== 0) }, text));
    });
    return;
  }
  if (prompt.kind === "input" && st && st.questions.length) {
    const open = st.questions.filter((q) => !q.answered);
    const required = st.questions.filter((q) => q.id !== "Summary");
    const openRequired = required.filter((q) => !q.answered);
    b.hidden = false;
    b.append(el("span", { class: "msg" }, openRequired.length ? `${openRequired.length} of ${required.length} questions in ${st.slug} still open.` : `All ${required.length} questions in ${st.slug} are answered.`, prompt.asksDone ? " Claude Code is waiting for done." : ""));
    if (open.length) b.append(el("button", { class: "btn", onclick: () => { viewStage = st.slug; selected = { type: "q", stage: st.slug, id: open[0].id }; renderAll(); } }, "Show next open question"));
    b.append(el("button", { class: `btn done${prompt.asksDone && !openRequired.length ? " pulse" : ""}`, onclick: sendDone }, "Done"));
  }
}

async function sendDone() {
  try {
    await api("/api/done", {});
    toast('Sent "done" to Claude Code.');
  } catch (e) {
    toast(e.message);
  }
}

async function choose(o, thenChange) {
  try {
    await api("/api/choose", { n: o.n });
    if (thenChange) openChange([]);
  } catch (e) {
    toast(e.message);
  }
}

// ---------- change request ----------
function openChange(preset) {
  const list = $("changeList");
  list.replaceChildren();
  const st = currentStage();
  const items = [...preset];
  for (const f of record?.findings || []) {
    if (st && f.stage === st.slug && /Critical|Major/.test(f.severity) && !/resolved|fixed/i.test(f.status)) items.push(`Please address ${f.id} (${f.severity}): ${f.action}`);
  }
  for (const q of st?.questions || []) for (const c of liveConflicts(q)) items.push(`${q.id} conflicts with ${c.with}: ${c.note}. Please resolve this.`);
  if (!items.length) list.append(el("p", { class: "quiet" }, "No open findings or conflicts for this stage. Write what you want changed below."));
  items.forEach((text, i) => {
    list.append(el("label", {}, el("input", { type: "checkbox", value: text, checked: i < preset.length }), el("span", {}, text)));
  });
  $("changeText").value = "";
  $("changeDlg").showModal();
}

$("changeForm").addEventListener("submit", async (ev) => {
  if (ev.submitter?.value !== "send") return;
  const parts = [...$("changeList").querySelectorAll("input:checked")].map((c) => c.value);
  const own = $("changeText").value.trim();
  if (own) parts.push(own);
  if (!parts.length) {
    ev.preventDefault();
    toast("Tick something or write what should change.");
    return;
  }
  try {
    await api("/api/type", { text: parts.join(" ") });
    toast("Change request sent to Claude Code.");
  } catch (e) {
    toast(e.message);
  }
});

// ---------- terminal ----------
const term = new Terminal({ fontSize: 13, cursorBlink: true, convertEol: false, theme: { background: "#1e1e1e" } });
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open($("term"));
let ws = null;

function connect() {
  ws = new WebSocket(`ws://${location.host}/ws?t=${encodeURIComponent(token)}`);
  ws.onopen = () => resize();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "hello") {
      session = msg.session;
      term.reset();
      if (msg.history) term.write(msg.history);
      renderBar();
      renderBanner();
    } else if (msg.type === "out") term.write(msg.data);
    else if (msg.type === "prompt") {
      prompt = msg.prompt;
      renderBanner();
      if (prompt.kind !== "busy") loadRecord();
    } else if (msg.type === "session") {
      session = { ...session, running: msg.running };
      if (!msg.running) prompt = { kind: "none" };
      renderBar();
      renderBanner();
    } else if (msg.type === "record") loadRecord();
  };
  ws.onclose = () => setTimeout(connect, 1500);
}
term.onData((data) => ws?.readyState === 1 && ws.send(JSON.stringify({ type: "in", data })));
function resize() {
  try { fit.fit(); } catch { /* hidden */ }
  if (ws?.readyState === 1) ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
}
window.addEventListener("resize", resize);

// ---------- wiring ----------
$("intent").addEventListener("change", (ev) => {
  const [space, ...rest] = ev.target.value.split("/");
  picked = { space, dir: rest.join("/") };
  viewStage = null;
  selected = null;
  loadRecord();
});
for (const [id, mode] of [["startNew", "new"], ["startCont", "continue"]]) {
  $(id).addEventListener("click", async () => {
    try {
      session = await api("/api/session/start", { mode });
      renderBar();
      term.focus();
    } catch (e) {
      toast(e.message);
    }
  });
}
for (const tab of document.querySelectorAll("#tabs button")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll("#tabs button")) t.setAttribute("aria-selected", String(t === tab));
    $("graphWrap").hidden = tab.dataset.tab !== "graph";
    $("log").hidden = tab.dataset.tab !== "log";
  });
}

if (!token) toast("Open the page from the link the server printed.");
connect();
loadRecord();
