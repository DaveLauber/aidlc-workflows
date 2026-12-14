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
let viewUnit = null; // a Construction Unit the person picked; null shows the Unit in work
let viewStage = null; // stage slug shown in the graph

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
  const params = new URLSearchParams();
  if (picked) {
    params.set("space", picked.space);
    params.set("dir", picked.dir);
  }
  if (viewUnit) params.set("unit", viewUnit);
  const q = params.size ? `?${params}` : "";
  try {
    record = await api(`/api/record${q}`);
  } catch (e) {
    toast(e.message);
    return;
  }
  session = record.session || session;
  followClaude();
  if (!viewStage || !record.stages.some((s) => s.slug === viewStage)) viewStage = record.current || record.stages.find((s) => s.questions.length)?.slug || null;
  renderAll();
}

// Fixes sent for review findings, kept in this browser per intent until the reviewer closes the finding.
const fixesKey = () => `aidlc-webui-fixes:${record?.intent?.space}/${record?.intent?.dir}`;
function sentFixes() {
  try {
    return JSON.parse(localStorage.getItem(fixesKey()) || "{}");
  } catch {
    return {};
  }
}
function markFix(f, kind) {
  const all = sentFixes();
  all[`${f.stage}:${f.id}`] = { at: new Date().toISOString(), kind };
  localStorage.setItem(fixesKey(), JSON.stringify(all));
}
// Open findings with a fix sent and no re-check after it; closed ones drop out.
function awaitingRecheck() {
  const all = sentFixes();
  const out = [];
  let changed = false;
  for (const [key, v] of Object.entries(all)) {
    const f = record?.findings.find((x) => `${x.stage}:${x.id}` === key);
    if (!f?.open) {
      delete all[key];
      changed = true;
    } else if (v.kind === "fix") out.push({ f, at: v.at });
  }
  if (changed) localStorage.setItem(fixesKey(), JSON.stringify(all));
  return out;
}
const findingOf = (ref) => ref && record?.findings.find((x) => x.id === ref.id && x.stage === ref.stage);
const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// ---------- what Claude Code is talking about ----------
let follow = localStorage.getItem("aidlc-webui-follow") !== "off";
let aboutKey = "";
let aboutIds = [];
let aboutStage = null; // a stage Claude's latest reply names
// Turns the ids in Claude's latest reply into graph items. A stage named in the
// reply (a path or its name) decides which stage a Q or R number belongs to.
function mentionedIds(about) {
  if (!record || !about) return [];
  const slugs = new Set(record.stages.map((s) => s.slug));
  const hinted = about.words.filter((w) => slugs.has(w));
  aboutStage = hinted[0] || null;
  const stages = [...hinted, record.current, viewStage].filter(Boolean);
  const has = (id) => Boolean(gnode(id));
  const out = [];
  for (const ref of about.refs) {
    let id = null;
    if (/^[RN]-\d+$/.test(ref)) id = stages.map((s) => `f:${s}:${ref}`).find(has) || record.graph.nodes.find((n) => n.kind === "f" && n.label.startsWith(`${ref} `))?.id;
    else if (/^Q\d+$/.test(ref)) id = stages.map((s) => `q:${s}:${ref}`).find(has);
    else if (/^N?FR\d+$/.test(ref)) id = has(`r:${ref}`) ? `r:${ref}` : null;
    else if (/^US\d+/.test(ref)) id = [`s:${ref}`, `s:${ref}.1`].find(has);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
function followClaude() {
  if (prompt.kind !== "input") return;
  aboutIds = mentionedIds(prompt.about);
  // While Claude asks something, follow only what the question itself names:
  // an item the reply merely mentions would put an unrelated card next to it.
  const qs = chatQs();
  const asked = qs.length ? mentionedIds({ ...prompt.about, refs: [...new Set(qs.map((q) => `${q.ref} ${q.text}`).join(" ").match(/\b([RN]-\d+|N?FR\d+|US\d+(?:\.\d+)?|Q\d+)\b/g) || [])] }) : aboutIds;
  const key = `${aboutIds.join(" ")}|${asked.join(" ")}|${qs.length}`;
  if (key === aboutKey) return;
  aboutKey = key;
  if (!follow) return;
  selEdge = null;
  if (asked.length) {
    const n = gnode(asked[0]);
    if (n?.stage) viewStage = n.stage;
    trail = [asked[0]];
  } else if (qs.length) trail = [];
}
function renderAbout() {
  const box = $("about");
  box.replaceChildren();
  box.hidden = !aboutIds.length && !session.running;
  if (box.hidden) return;
  box.append(el("span", { class: "quiet" }, aboutIds.length ? "Claude Code is talking about:" : "Claude Code's last reply names no answer, requirement, story or finding."));
  for (const id of aboutIds) {
    const n = gnode(id);
    box.append(el("button", { type: "button", class: `chip ${n.kind}${n.kind === "f" ? ` ${n.state}` : ""}${trail.at(-1) === id ? " on" : ""}`, title: n.title, onclick: () => { if (n.stage) viewStage = n.stage; selEdge = null; trail = [id]; renderAll(); } }, n.kind === "q" ? `${n.stage} ${n.label.split(" ")[1]}` : n.kind === "f" ? n.label : n.label.split(" ")[0]));
  }
  const cb = el("input", { type: "checkbox" });
  cb.checked = follow;
  cb.onchange = () => {
    follow = cb.checked;
    localStorage.setItem("aidlc-webui-follow", follow ? "on" : "off");
  };
  box.append(el("label", { class: "follow" }, cb, " Follow Claude"));
}

// ---------- questions Claude Code asks only in chat ----------
let chatKey = "";
let chatAnswers = {};
const chatQs = () => (prompt.kind === "input" && prompt.questions?.length ? prompt.questions : []);
// Rebuilt only when the questions change, so typing in a box is never interrupted.
function renderChat() {
  const box = $("chatq");
  const qs = chatQs();
  const qKey = qs.map((q) => `${q.n}|${q.text}`).join("\n");
  // Rebuilt when the record changes too, for the findings it shows; answers typed so far are kept.
  const key = `${record ? record.readAt : ""}\n${qKey}`;
  if (key === chatKey) return;
  if (!chatKey.endsWith(`\n${qKey}`)) chatAnswers = {};
  chatKey = key;
  box.replaceChildren();
  box.hidden = !qs.length;
  if (!qs.length) return;
  box.append(el("h3", {}, `Claude Code asks you ${qs.length === 1 ? "a question" : `${qs.length} questions`} in chat`), el("p", { class: "quiet" }, "Pick an answer or write your own, then send them all at once. They are typed into Claude Code as your reply."));
  for (const q of qs) {
    const input = el("input", { placeholder: "Your answer" });
    const chips = [];
    const set = (text) => {
      chatAnswers[q.n] = text;
      input.value = text;
      for (const c of chips) c.classList.toggle("on", c.textContent === text);
    };
    input.addEventListener("input", () => set(input.value));
    const refId = q.ref ? mentionedIds({ refs: [q.ref.split(" ")[0]], words: prompt.about?.words || [] })[0] : null;
    const head = el("div", {}, q.n ? el("strong", {}, `${q.n}. `) : null, refId ? el("button", { type: "button", class: "ref", title: "Show it in the graph", onclick: () => { const n = gnode(refId); if (n?.stage) viewStage = n.stage; selEdge = null; trail = [refId]; renderAll(); } }, q.ref) : q.ref ? el("strong", {}, `${q.ref} `) : null);
    const row = el("div", { class: "cq" }, head);
    // What the question is about: the finding it names, from the review on file.
    const fnode = refId && gnode(refId);
    const fd = fnode?.kind === "f" ? record.findings.find((x) => `f:${x.stage}:${x.id}` === refId) : null;
    if (fd) row.append(el("div", { class: `box ${/Critical|Major/.test(fd.severity) ? "bad" : "why"}` }, el("strong", {}, `${fd.id} (${fd.severity}, ${fd.stage} review): `), fd.finding, fd.action ? el("div", { style: "margin-top:4px" }, el("strong", {}, "Reviewer suggests: "), fd.action) : null));
    row.append(el("p", { class: "qt" }, el("strong", {}, q.engine ? "AI-DLC asks: " : "Claude asks: "), q.text));
    // What the answers this question names say now, so a choice that clashes with them is visible.
    const says = [...new Set(`${q.ref} ${q.text} ${q.options.join(" ")}`.match(/\bQ\d+\b/g) || [])].map(answerSays).filter(Boolean);
    if (says.length) row.append(el("div", { class: "box why" }, el("strong", {}, "Your answers now: "), ...says.flatMap((t, i) => (i ? [el("br"), t] : [t]))));
    q.options.forEach((o, i) => {
      const detail = q.details?.[i];
      const c = el("button", { type: "button", class: "ch", title: detail || "", onclick: () => set(o) }, o);
      chips.push(c);
      row.append(c);
    });
    // What each choice means, as AI-DLC wrote it.
    const meant = q.options.map((o, i) => [o, q.details?.[i]]).filter(([, d]) => d);
    if (meant.length) row.append(el("ul", { class: "quiet" }, ...meant.map(([o, d]) => el("li", {}, el("strong", {}, `${o}: `), d))));
    row.append(input);
    if (chatAnswers[q.n]) set(chatAnswers[q.n]);
    box.append(row);
  }
  box.append(el("button", { type: "button", class: "btn accept", style: "margin-top:8px", onclick: sendChatAnswers }, "Send answers"));
}
// The person's answer to a question Claude names by number: in the stage the reply names, else the current one, else any.
function answerSays(qid) {
  const slugs = new Set(record?.stages.map((s) => s.slug) || []);
  const order = [...(prompt.about?.words || []).filter((w) => slugs.has(w)), record?.current, viewStage, ...slugs];
  const q = order.map((sl) => stageBySlug(sl)?.questions.find((x) => x.id === qid && x.answered)).find(Boolean);
  if (!q) return null;
  const o = q.options.find((x) => x.key === q.chosen);
  return `${qid} (${q.title}): ${o ? `${o.key}. ${o.text}` : q.answer}`;
}
async function sendChatAnswers() {
  const qs = chatQs();
  const parts = qs.filter((q) => (chatAnswers[q.n] || "").trim()).map((q) => (q.n === 0 ? chatAnswers[q.n].trim() : `${q.n}.${q.ref ? ` ${q.ref}:` : ""} ${chatAnswers[q.n].trim().replace(/[.]$/, "")}.`));
  if (!parts.length) return toast("Pick or write at least one answer.");
  if (parts.length < qs.length && !confirm(`You answered ${parts.length} of ${qs.length}. Send these now?`)) return;
  try {
    await api("/api/type", { text: parts.join(" ") });
    toast("Your answers were sent to Claude Code.");
  } catch (e) {
    toast(e.message);
  }
}

function stageBySlug(slug) {
  return record?.stages.find((s) => s.slug === slug) || null;
}
function currentStage() {
  return stageBySlug(record?.current);
}

function renderAll() {
  renderChat();
  renderAbout();
  renderBar();
  renderStages();
  renderGraph();
  renderLog();
  renderCard();
  renderBanner();
}

// The webui-decisions plugin: checked and, when this checkout has a newer one, updated at server start.
let pluginState = null;
$("plug").addEventListener("click", () => {
  $("plugNote").textContent = pluginState?.note || "";
  $("plugRetry").hidden = pluginState?.state !== "failed";
  $("plugDlg").showModal();
});
$("plugRetry").addEventListener("click", async () => {
  $("plugNote").textContent = "Checking and updating the plugin…";
  try {
    const r = await api("/api/plugin", {});
    if (r.plugin) showPlugin(r.plugin);
    $("plugNote").textContent = r.plugin?.note || "";
    $("plugRetry").hidden = r.plugin?.state !== "failed";
  } catch (e) {
    $("plugNote").textContent = e.message;
  }
});
function showPlugin(p) {
  pluginState = p;
  const pill = $("plug");
  pill.hidden = p.state === "off";
  pill.title = p.note;
  pill.textContent = { current: `plugin ${p.version}`, updated: `plugin updated to ${p.version}`, installed: `plugin ${p.version} installed`, failed: "plugin update failed" }[p.state] || "";
  pill.className = `pill${p.state === "current" ? " on" : p.state === "failed" ? " bad" : " warn"}`;
  if (p.state !== "current") toast(p.note);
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
        { class: s.status, "aria-current": s.slug === viewStage ? "true" : "false", title: `${s.number} ${s.slug} (${s.status})`, onclick: () => { viewStage = s.slug; trail = []; selEdge = null; if (viewUnit) { viewUnit = null; loadRecord(); } else renderAll(); } },
        el("span", { class: "dot" }),
        el("span", {}, s.slug),
        count,
      ),
    );
    // Construction runs each stage once per Unit.
    if (s.units?.length && (s.status === "current" || s.units.some((u) => u.state !== "todo"))) {
      const words = { done: "documents written", started: "in work", todo: "not started" };
      const pick = (u) => () => { viewStage = s.slug; viewUnit = u.name; trail = []; selEdge = null; loadRecord(); };
      nav.append(
        el(
          "div",
          { class: "units" },
          ...s.units.map((u) =>
            el(
              "button",
              { type: "button", class: `unit ${u.state}`, "aria-current": s.slug === viewStage && u.name === record.shownUnit ? "true" : "false", title: `${u.name}: ${words[u.state]}. Click to see its questions and links.`, onclick: pick(u) },
              el("span", { class: "dot" }),
              u.name,
              u.name === record.activeUnit && s.slug === record.current ? el("span", { class: "count open" }, "in work") : null,
            ),
          ),
        ),
      );
    }
  }
}

// ---------- graph ----------
// Without a focus the graph shows one stage: its own items and what they link to.
// Clicking an item focuses it: the item, what it links to (full colour) and the
// next ring out (faded). The trail above the graph walks back.
let trail = []; // focused node ids, oldest first
let selEdge = null; // index into record.graph.edges
const COL = { q: 0, r: 1, s: 2, d: 3, f: 4 };
const HEADS = ["ANSWERS", "REQUIREMENTS", "STORIES", "UNITS", "REVIEW FINDINGS"];
const KIND_NAME = { q: "question", r: "requirement", s: "story", d: "unit", f: "review finding" };

function gnode(id) {
  return record?.graph.nodes.find((n) => n.id === id) || null;
}
function neighbours(id) {
  const out = [];
  for (const e of record.graph.edges) {
    if (e.a === id) out.push(e.b);
    else if (e.b === id) out.push(e.a);
  }
  return out;
}

function graphView() {
  const focus = trail.at(-1);
  if (focus && gnode(focus)) {
    const ring1 = new Set(neighbours(focus));
    ring1.delete(focus);
    const ring2 = new Set();
    for (const n of ring1) for (const m of neighbours(n)) if (m !== focus && !ring1.has(m) && ring2.size < 30) ring2.add(m);
    return { focus, strong: new Set([focus, ...ring1]), faint: ring2 };
  }
  const own = record.graph.nodes.filter((n) => n.stage === viewStage).map((n) => n.id);
  const strong = new Set(own);
  const faint = new Set();
  for (const id of own) for (const m of neighbours(id)) if (!strong.has(m)) faint.add(m);
  return { focus: null, strong, faint };
}

function renderTrail() {
  const t = $("trail");
  t.replaceChildren();
  if (!trail.length) {
    t.hidden = true;
    return;
  }
  t.hidden = false;
  t.append(el("button", { type: "button", class: "crumb", onclick: () => focusOn(null) }, `Whole ${viewStage || "stage"}`));
  trail.forEach((id, i) => {
    t.append(el("span", { class: "sep" }, "›"));
    t.append(el("button", { type: "button", class: `crumb${i === trail.length - 1 ? " cur" : ""}`, onclick: () => focusOn(id) }, gnode(id)?.label || id));
  });
}

// Opens a question's card on its own, for answering it.
function showQuestion(slug, id) {
  viewStage = slug;
  selEdge = null;
  trail = [`q:${slug}:${id}`];
  renderAll();
}
function focusOn(id) {
  selEdge = null;
  if (id === null) trail = [];
  else {
    const i = trail.indexOf(id);
    trail = i >= 0 ? trail.slice(0, i + 1) : [...trail, id];
  }
  renderGraph();
  renderCard();
}

function renderGraph() {
  const svg = $("graph");
  svg.replaceChildren();
  renderTrail();
  if (!record?.graph.nodes.length) {
    svg.setAttribute("width", 600);
    svg.setAttribute("height", 80);
    const t = sv("text", { x: 20, y: 40 });
    t.textContent = record?.intent ? "Nothing to show for this stage yet." : "No AI-DLC record in this project yet. Start Claude Code and run /aidlc.";
    svg.append(t);
    return;
  }
  const v = graphView();
  const shown = [...v.strong, ...v.faint].map(gnode).filter(Boolean);
  const order = (n) => (n.id === v.focus ? 0 : v.strong.has(n.id) ? 1 : 2);
  shown.sort((a, b) => order(a) - order(b));
  const W = 184;
  const H = 44;
  const GAP = 16;
  const X = [10, 226, 442, 658, 874];
  const top = 34;
  const cnt = [0, 0, 0, 0, 0];
  const pos = new Map();
  for (const n of shown) {
    const c = COL[n.kind];
    pos.set(n.id, { x: X[c], y: top + cnt[c]++ * (H + GAP), n });
  }
  HEADS.forEach((h, i) => {
    const t = sv("text", { x: X[i], y: 20, class: "head" });
    t.textContent = h;
    svg.append(t);
  });
  svg.setAttribute("width", X[4] + W + 20);
  svg.setAttribute("height", top + Math.max(...cnt, 1) * (H + GAP) + 10);

  record.graph.edges.forEach((e, i) => {
    const p = pos.get(e.a);
    const q = pos.get(e.b);
    if (!p || !q) return;
    // Lines between two items of the outer ring are left out: they are a step away from what is in focus.
    if (v.faint.has(e.a) && v.faint.has(e.b)) return;
    const bad = e.kind === "conflict";
    const near = v.focus ? e.a === v.focus || e.b === v.focus : v.strong.has(e.a) && v.strong.has(e.b);
    let d;
    let mx;
    let my;
    if (p.x === q.x) {
      const x = p.x + W;
      d = `M${x} ${p.y + H / 2} C${x + 55} ${p.y + H / 2} ${x + 55} ${q.y + H / 2} ${x} ${q.y + H / 2}`;
      mx = x + 41;
      my = (p.y + q.y) / 2 + H / 2;
    } else {
      const [L, R] = p.x < q.x ? [p, q] : [q, p];
      const x1 = L.x + W;
      const x2 = R.x;
      const m = (x1 + x2) / 2;
      d = `M${x1} ${L.y + H / 2} C${m} ${L.y + H / 2} ${m} ${R.y + H / 2} ${x2} ${R.y + H / 2}`;
      mx = m;
      my = (L.y + R.y) / 2 + H / 2;
    }
    const hit = sv("path", { d, class: "hit" });
    const tip = sv("title");
    tip.textContent = `${gnode(e.a)?.label} – ${gnode(e.b)?.label}: ${e.kind === "conflict" ? "contradiction" : e.kind}. Click for details.`;
    hit.append(tip);
    hit.addEventListener("click", () => edgeCard(i));
    svg.append(hit);
    svg.append(sv("path", { d, class: `edge${near && !bad ? " near" : ""}${bad ? " bad" : ""}${selEdge === i ? " sel" : ""}` }));
    if (bad) {
      const x = sv("g", { class: "xmark", transform: `translate(${mx},${my})` });
      x.append(sv("circle", { r: 10 }));
      x.append(sv("path", { d: "M-4 -4L4 4M4 -4L-4 4" }));
      const t2 = sv("title");
      t2.textContent = "Contradiction. Click for details.";
      x.append(t2);
      x.addEventListener("click", () => edgeCard(i));
      svg.append(x);
    }
  });

  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  for (const [id, p] of pos) {
    const n = p.n;
    const g = sv("g", { class: `node ${n.kind} ${n.state}${id === v.focus ? " focus" : ""}${v.faint.has(id) ? " faint" : ""}`, transform: `translate(${p.x},${p.y})`, tabindex: "0" });
    g.dataset.id = id;
    g.append(sv("rect", { width: W, height: H, rx: 8 }));
    // Review findings carry their severity as a coloured bar on the left: thicker and darker the worse it is.
    if (n.kind === "f") g.append(sv("rect", { class: "sevbar", x: 0, y: 0, width: { Critical: 10, Major: 6, Minor: 4 }[n.state] || 4, height: H, rx: 3 }));
    const a = sv("text", { x: n.kind === "f" ? 16 : 10, y: 18, class: "lbl" });
    a.textContent = clip(n.kind === "f" && n.stage !== (gnode(v.focus)?.stage || viewStage) ? `${n.label} · ${n.stage.split("-")[0]}` : n.label, 29);
    const b = sv("text", { x: n.kind === "f" ? 16 : 10, y: 34 });
    b.textContent = clip(n.title || n.text, 29);
    g.append(a, b);
    const tip = sv("title");
    tip.textContent = `${n.label}: ${n.title}`;
    g.append(tip);
    g.addEventListener("click", () => focusOn(id));
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") focusOn(id);
    });
    g.addEventListener("mouseenter", () => hover(id));
    g.addEventListener("mouseleave", () => hover(null));
    svg.append(g);
  }
}

// Hovering an item lights it in the graph and in the side card at once.
function hover(id) {
  for (const x of document.querySelectorAll(".hl")) x.classList.remove("hl");
  if (!id) return;
  for (const x of document.querySelectorAll("[data-id]")) if (x.dataset.id === id) x.classList.add("hl");
}

// A button in the side card that goes to an item.
function itemButton(id, note) {
  const n = gnode(id);
  if (!n) return null;
  const b = el("button", { type: "button", class: "item", onclick: () => focusOn(id) }, el("strong", {}, n.label), " ", n.title, note ? el("small", {}, note) : null);
  b.dataset.id = id;
  b.addEventListener("mouseenter", () => hover(id));
  b.addEventListener("mouseleave", () => hover(null));
  return b;
}

function connectedList(id) {
  const rows = [];
  record.graph.edges.forEach((e, i) => {
    if (e.a !== id && e.b !== id) return;
    const other = e.a === id ? e.b : e.a;
    const what = e.kind === "conflict" ? "contradicts" : e.kind === "source" ? (e.a === id ? "shapes" : "rests on") : e.kind === "covers" ? (e.a === id ? "delivered by" : "delivers") : e.a === id ? "names" : "named by";
    const b = itemButton(other, what);
    if (!b) return;
    if (e.kind === "conflict") {
      b.classList.add("bad");
      b.onclick = () => edgeCard(i);
    }
    rows.push(b);
  });
  return rows.length ? [el("div", { class: "tag", style: "margin-top:14px" }, "Connected, click to go there"), el("div", { class: "items" }, rows)] : [];
}

function liveConflicts(q) {
  return (q.detail?.conflicts || []).filter((c) => !c.option || !q.answered || q.chosen === c.option);
}

// ---------- line details ----------
function edgeCard(i) {
  selEdge = i;
  renderGraph();
  const e = record.graph.edges[i];
  const card = $("card");
  card.replaceChildren();
  const A = gnode(e.a);
  const B = gnode(e.b);
  if (e.kind !== "conflict") {
    const name = { source: "rests on an answer", covers: "delivered by a story", names: "named by a review finding" }[e.kind];
    card.append(el("div", { class: "tag" }, `link · ${name}`), el("h2", {}, `${A.label} → ${B.label}`), el("p", {}, e.why), itemButton(e.a), itemButton(e.b), el("p", { class: "src" }, `From: ${e.src}`));
    return;
  }
  const c = e.conflict;
  card.append(
    el("div", { class: "tag" }, "contradiction"),
    el("h2", {}, `${A.label} ⊗ ${B.label}`),
    el("p", {}, c.why),
    el("div", { class: "quote" }, c.sideA || A.title),
    itemButton(e.a),
    el("div", { class: "quote" }, c.sideB || B.title),
    itemButton(e.b),
    el("p", { class: "src" }, `Found in: ${e.src}`),
  );
  resolutionList(card, c.resolutions, [e.a, e.b], findingOf(c.finding));
  if (c.finding) recheckBlock(card, findingOf(c.finding));
}

function resolutionList(card, resolutions, touches, finding) {
  if (!resolutions?.length) return;
  card.append(el("div", { class: "tag", style: "margin-top:12px" }, "Ways to resolve it, click one to have Claude Code do it"));
  for (const r of resolutions) {
    card.append(
      el(
        "button",
        { type: "button", class: `fix${r.recommended ? " rec" : ""}`, onclick: () => openResolve(r, touches, finding, "fix") },
        el("strong", {}, r.label),
        r.recommended ? el("span", { class: "b-rec" }, "recommended") : null,
        r.effects ? el("div", { class: "eff" }, r.effects) : null,
      ),
    );
  }
}

// The re-check step: a fix leaves the finding open until the reviewer looks again.
function recheckBlock(card, f) {
  if (!f) return;
  if (!f.open) {
    card.append(el("p", { class: "box ok" }, `${f.id} is closed: the reviewer marked it ${f.status}.`));
    return;
  }
  const sent = sentFixes()[`${f.stage}:${f.id}`];
  const go = () => openResolve({ message: f.recheck }, [], f, "recheck");
  if (sent?.kind === "fix") {
    card.append(
      el("div", { class: "box note" }, el("strong", {}, `Fix sent at ${hhmm(sent.at)}. `), `${f.id} stays open until the reviewer re-checks it.`),
      el("button", { type: "button", class: "btn accept", onclick: go }, `Re-check ${f.id}`),
    );
  } else if (sent?.kind === "recheck") {
    card.append(el("div", { class: "box note" }, `Re-check of ${f.id} asked at ${hhmm(sent.at)}. It closes when the reviewer's new review marks it fixed.`), el("button", { type: "button", class: "btn", onclick: go }, `Ask again for a re-check of ${f.id}`));
  } else {
    card.append(el("button", { type: "button", class: "btn", style: "margin-top:8px", onclick: go }, `Already fixed? Re-check ${f.id}`));
  }
}

// The confirm step before a resolution is typed into Claude Code as the person's turn.
let resolving = null;
function openResolve(r, touches, finding, kind) {
  const notes = $("resolveNotes");
  notes.replaceChildren();
  resolving = finding ? { finding, kind } : null;
  let message = r.message;
  // Agent-written resolutions for a finding get the re-check asked in the same turn.
  if (finding && kind === "fix" && !/re-?check/i.test(message)) message += ` Then have the reviewer re-check ${finding.id} so it is closed.`;
  $("resolveText").value = message;
  const done = [...new Set(touches.map((id) => gnode(id)?.stage).filter((s) => s && stageBySlug(s)?.status === "done"))];
  if (done.length) notes.append(el("p", { class: "box note" }, `This touches ${done.join(" and ")}, which you already approved. AI-DLC will go back to it, change it, and ask you to approve it again before it returns to ${record.current || "the current stage"}.`));
  if (!session.running) notes.append(el("p", { class: "box bad" }, "Claude Code is not running. Start it first."));
  else if (prompt.kind !== "input") notes.append(el("p", { class: "box note" }, prompt.kind === "busy" ? "Claude Code is busy. Send works once it waits for you." : "Claude Code is showing a choice. Answer it first, then send."));
  $("resolveSend").disabled = !session.running || prompt.kind !== "input";
  $("resolveDlg").showModal();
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
  if (!record) return;
  let id = trail.at(-1);
  if (!id && !chatQs().length) {
    const st = stageBySlug(viewStage);
    const firstOpen = st?.questions.find((q) => !q.answered);
    if (firstOpen) id = `q:${st.slug}:${firstOpen.id}`;
  }
  const n = id && gnode(id);
  if (!n) {
    card.append(el("p", { class: "quiet" }, "Click an answer, requirement, story or finding to focus on it. Click a line to see what links them."));
    return;
  }
  if (n.kind === "q") {
    const [, stage, qId] = n.id.split(":");
    questionCard(card, stage, qId);
  } else {
    card.append(el("div", { class: "tag" }, `${KIND_NAME[n.kind]} · ${n.stage}${n.kind === "f" ? ` · ${record.findings.find((f) => `f:${f.stage}:${f.id}` === n.id)?.status || ""}` : ""}`));
    card.append(el("h2", n.kind === "f" && n.state === "Critical" ? { class: "crit" } : {}, n.label));
    if (n.kind === "f") {
      const fd = record.findings.find((x) => `f:${x.stage}:${x.id}` === n.id);
      if (fd?.open && prompt.about?.closed?.includes(fd.id)) card.append(el("div", { class: "box note" }, `Claude Code says ${fd.id} is closed, but the review on record still marks it ${fd.status}. It shows as closed once AI-DLC records a review that says so.`));
      if (fd?.draft) card.append(el("div", { class: "box draft" }, "From the review that is running now. AI-DLC has not recorded its verdict yet, so these findings can still change."));
      card.append(el("p", {}, n.title));
      if (n.text && !/^(none|n\/a|-)?\.?$/i.test(n.text.trim())) card.append(el("div", { class: "box why" }, el("strong", {}, "Required action: "), n.text));
    } else {
      card.append(el("p", { class: "lead" }, n.title));
      if (n.text) card.append(el("p", { class: "ctx" }, n.text.replace(/\*\*/g, "")));
    }
    if (n.kind === "f") {
      const f = record.findings.find((x) => `f:${x.stage}:${x.id}` === n.id);
      if (f) {
        if (f.open) resolutionList(card, f.resolutions, neighbours(n.id), f);
        recheckBlock(card, f);
      }
    }
  }
  card.append(...connectedList(n.id));
}

function questionCard(card, stageSlug, qId) {
  const st = stageBySlug(stageSlug);
  const q = st?.questions.find((x) => x.id === qId);
  if (!q) return card.append(el("p", { class: "quiet" }, "This question is no longer in the file."));
  const d = q.detail || {};
  const put = (...kids) => card.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  put(
    el("div", { class: "tag" }, `${st.slug}${st.unit ? ` · unit ${st.unit}` : ""} · ${q.id}${q.tag ? ` · ${q.tag}` : ""}`),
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
    const list = [...(od.pros || []).map((x) => el("li", { class: "pro" }, x)), ...(od.cons || []).map((x) => el("li", { class: "con" }, x)), ...(od.changes || []).map((x) => el("li", { class: "chg" }, x))];
    let other = null;
    if (o.key === "X") other = el("input", { placeholder: "Your own words", value: chosen ? q.answer.replace(/^X[.:)]?\s*/, "") : "" });
    // The summary confirmation counts only as the person's own reply in chat, so its buttons type it.
    const isSummary = q.id === "Summary";
    const pick = !canWrite
      ? null
      : isSummary
        ? el("button", { type: "button", class: `btn pick ${/request changes/i.test(o.text) ? "change" : "accept"}`, onclick: () => (/request changes/i.test(o.text) ? openChange([], "Request changes: ") : reply(o.text)) }, "Reply with this")
        : el("button", { type: "button", class: "btn pick", onclick: () => answer(st, q, o.key, other ? other.value : undefined) }, chosen ? "Chosen" : q.answered ? "Change to this" : "Choose");
    if (pick && !isSummary && chosen && o.key !== "X") pick.disabled = true;
    put(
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
  if (q.id === "Summary" && canWrite) put(el("p", { class: "quiet" }, "AI-DLC takes this confirmation only as your reply to Claude Code, so these buttons type it there."));
  if (q.answered && !q.chosen) put(el("div", { class: "box why" }, el("strong", {}, "Your answer: "), q.answer));
  if (!q.detail && q.options.length && q.id !== "Summary") put(el("div", { class: "box note" }, "No pros and cons were written for this question. With the webui-decisions plugin on, the agent writes them next to every questions file."));
  if (!canWrite && st.status === "done") put(el("p", { class: "quiet" }, "This stage is approved. To change an answer, ask Claude Code to go back to it."));
}

async function answer(st, q, key, other) {
  try {
    const res = await api("/api/answer", { ...(record.intent ? { space: record.intent.space, dir: record.intent.dir } : {}), ...(record.shownUnit ? { unit: record.shownUnit } : {}), file: st.questionsFile, question: q.id, key, other, expected: q.answer });
    toast(`${q.id}: wrote "${res.written}" into the questions file. Click Done to tell Claude Code.`);
    // Claude Code takes an answer only with the person's word for it in chat, so Done says it.
    const label = q.options.find((o) => o.key === key)?.text;
    const said = `${st.slug}${st.unit ? ` (unit ${st.unit})` : ""} ${q.id}: ${key === "Other" || !label ? res.written : `${key} (${label.length > 80 ? `${label.slice(0, 77)}...` : label})`}`;
    setMyPicks([...myPicks().filter((x) => !x.startsWith(said.slice(0, said.indexOf(`${q.id}:`) + q.id.length + 1))), said]);
    renderBanner();
    await loadRecord();
    const next = stageBySlug(st.slug)?.questions.find((x) => !x.answered && x.id !== "Summary");
    if (next) showQuestion(st.slug, next.id);
    else renderBanner();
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
      b.append(el("button", { class: cls, title: o.detail || "", onclick: () => choose(o, isChange && i !== 0) }, text));
    });
    return;
  }
  // Answers picked here count for Claude Code only once the person's reply names them.
  const mine = prompt.kind === "input" ? myPicks() : [];
  if (mine.length) {
    b.hidden = false;
    // Questions still open in the file come first, so every one can be answered before sending.
    const open = (st?.questions || []).filter((q) => !q.answered && q.id !== "Summary");
    b.append(el("span", { class: "msg" }, el("strong", {}, "You picked: "), mine.join("; "), ".", open.length ? ` ${open.length} more question${open.length === 1 ? "" : "s"} in ${st.slug} still open.` : " Claude Code takes them once you send them."));
    if (open.length) b.append(el("button", { class: "btn accept pulse", onclick: () => showQuestion(st.slug, open[0].id) }, `Next question (${open[0].id})`));
    b.append(el("button", { class: `btn done${open.length ? "" : " pulse"}`, onclick: sendDone }, open.length ? "Done: send what I picked so far" : "Done: send my answers"));
    return;
  }
  const one = chatQs().length === 1 && chatQs()[0].n === 0 ? chatQs()[0] : null;
  if (one) {
    b.hidden = false;
    b.append(el("span", { class: "msg" }, el("strong", {}, one.engine ? "AI-DLC asks: " : "Claude Code asks: "), one.text));
    one.options.forEach((o, i) => {
      b.append(el("button", { class: `btn ${i === 0 ? "accept" : /^no\b/i.test(o) ? "change" : ""}`, title: one.details?.[i] || "", onclick: () => reply(o) }, o.length <= 2 && one.details?.[i] ? `${o}: ${one.details[i].length > 60 ? `${one.details[i].slice(0, 57)}...` : one.details[i]}` : o));
    });
    b.append(el("button", { class: "btn", onclick: () => { $("side").scrollTop = 0; $("chatq").querySelector("input")?.focus(); } }, one.options.length ? "Answer in my own words" : "Answer it"));
    return;
  }
  if (chatQs().length) {
    const n = chatQs().length;
    b.hidden = false;
    b.append(el("span", { class: "msg" }, el("strong", {}, `Claude Code asks you ${n === 1 ? "a question" : `${n} questions`} in chat. `), "Answer them in the panel on the right."));
    b.append(el("button", { class: "btn accept", onclick: () => { $("side").scrollTop = 0; $("chatq").querySelector("input")?.focus(); } }, "Answer them"));
    return;
  }
  if (prompt.kind === "input" && prompt.asksSummary) {
    b.hidden = false;
    b.append(el("span", { class: "msg" }, el("strong", {}, "Claude Code asks: "), `Does the ${aboutStage || st?.slug || ""} summary look correct?`.replace("the  ", "the ")));
    b.append(el("button", { class: "btn accept", onclick: () => reply("Looks correct") }, "Looks correct"));
    b.append(el("button", { class: "btn change", onclick: () => openChange([], "Request changes: ") }, "Request changes"));
    return;
  }
  const waiting = prompt.kind === "input" ? awaitingRecheck() : [];
  if (waiting.length) {
    b.hidden = false;
    const ids = waiting.map((w) => w.f.id).join(", ");
    b.append(el("span", { class: "msg" }, el("strong", {}, `Fix sent for ${ids}. `), waiting.length > 1 ? "They stay open until the reviewer re-checks them." : "It stays open until the reviewer re-checks it."));
    for (const w of waiting) b.append(el("button", { class: "btn accept", onclick: () => openResolve({ message: w.f.recheck }, [], w.f, "recheck") }, `Re-check ${w.f.id}`));
  }
  if (record?.activeUnit && record.shownUnit !== record.activeUnit) {
    b.hidden = false;
    b.append(el("span", { class: "msg" }, `You are looking at ${record.shownUnit}. Claude Code works on ${record.activeUnit}.`));
    b.append(el("button", { class: "btn", onclick: () => { viewUnit = null; viewStage = record.current; trail = []; loadRecord(); } }, `Back to ${record.activeUnit}`));
    return;
  }
  if (prompt.kind === "input" && st && st.questions.length) {
    const open = st.questions.filter((q) => !q.answered);
    const required = st.questions.filter((q) => q.id !== "Summary");
    const openRequired = required.filter((q) => !q.answered);
    b.hidden = false;
    b.append(el("span", { class: "msg" }, openRequired.length ? `${openRequired.length} of ${required.length} questions in ${st.slug} still open.` : `All ${required.length} questions in ${st.slug} are answered.`, prompt.asksDone ? " Claude Code is waiting for done." : ""));
    if (open.length) b.append(el("button", { class: "btn", onclick: () => showQuestion(st.slug, open[0].id) }, "Show next open question"));
    b.append(el("button", { class: `btn done${prompt.asksDone && !openRequired.length ? " pulse" : ""}`, onclick: sendDone }, "Done"));
  }
}

async function reply(text) {
  try {
    await api("/api/type", { text });
    toast(`Sent "${text}" to Claude Code.`);
  } catch (e) {
    toast(e.message);
  }
}

// Answers picked in the page since the last Done, as Done will say them.
const pickedKey = () => `aidlc-webui-picked:${record?.intent?.space}/${record?.intent?.dir}`;
function myPicks() {
  try {
    return JSON.parse(localStorage.getItem(pickedKey()) || "[]");
  } catch {
    return [];
  }
}
function setMyPicks(list) {
  localStorage.setItem(pickedKey(), JSON.stringify(list));
}
async function sendDone() {
  const list = myPicks();
  const text = list.length ? `done. I picked these answers in the web UI and confirm them: ${list.join("; ")}.` : "";
  try {
    if (text) await api("/api/type", { text });
    else await api("/api/done", {});
    setMyPicks([]);
    toast(text ? `Sent "${text}" to Claude Code.` : 'Sent "done" to Claude Code.');
    renderBanner();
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
let changePrefix = "";
function openChange(preset, prefix = "") {
  changePrefix = prefix;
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
    await api("/api/type", { text: changePrefix + parts.join(" ") });
    toast("Change request sent to Claude Code.");
  } catch (e) {
    toast(e.message);
  }
});

$("resolveForm").addEventListener("submit", async (ev) => {
  if (ev.submitter?.value !== "send") return;
  const text = $("resolveText").value.trim();
  if (!text) {
    ev.preventDefault();
    return;
  }
  try {
    await api("/api/type", { text });
    if (resolving) markFix(resolving.finding, resolving.kind);
    toast("Sent to Claude Code as your reply.");
    renderCard();
    renderBanner();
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
      renderChat();
      renderBanner();
      if (prompt.kind !== "busy") loadRecord();
    } else if (msg.type === "session") {
      session = { ...session, running: msg.running };
      if (!msg.running) prompt = { kind: "none" };
      renderChat();
      renderBar();
      renderBanner();
    } else if (msg.type === "record") loadRecord();
    else if (msg.type === "plugin") showPlugin(msg.plugin);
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
  trail = [];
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
