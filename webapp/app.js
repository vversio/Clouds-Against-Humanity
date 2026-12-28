// SPDX-License-Identifier: Apache-2.0
"use strict";

const REPO = "https://github.com/ChiefGyk3D/Clouds-Against-Humanity";
const RAW = new URL("..", location.href.split("#")[0]).href; // the repository root, wherever it is served from
const app = document.getElementById("app");
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const STATUS = {
  "draft": "The page calls itself an unverified draft.",
  "est. steps": "The steps were written from reading and were not run.",
  "unbuilt": "The page describes something that is not built or not applied.",
};

let catalog, groups;
let lab = null; // the open page: {id, path, title, steps, index}
let files = null; // the path open in the Files tab, or null for the tree
let glossary = null;

// -- saved state ------------------------------------------------------------------

const state = Object.assign(
  { done: {}, at: {}, notes: {}, last: "", shell: "", theme: "", whole: false, bench: innerWidth > 900, tab: "commands", split: 58 },
  (() => { try { return JSON.parse(localStorage.getItem("cah-labs")) || {}; } catch { return {}; } })(),
);
const save = () => { try { localStorage.setItem("cah-labs", JSON.stringify(state)); } catch { /* private mode: progress lasts until the tab closes */ } };
// Another tab may have saved since: take its progress and notes first, or the next save here would erase them.
function pull() {
  try {
    const { done, at, notes, last } = JSON.parse(localStorage.getItem("cah-labs"));
    Object.assign(state, { done, at, notes, last });
  } catch { return; } // nothing saved yet, or no storage
  const box = $("#notes"), text = box && (state.notes[lab.path] || "");
  if (box && box.value !== text) box.value = text;
}
const applyTheme = () => { document.documentElement.style.colorScheme = state.theme || "light dark"; };
const isDark = () => (state.theme ? state.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);

// -- catalog helpers ----------------------------------------------------------------

const page = id => catalog.pages[id];
const pagesOf = group => group.courses.flatMap(c => c.pages);
const doneIn = ids => ids.filter(id => state.done[id]).length;
const href = (id, at) => `#/lab/${id}${at ? `?at=${encodeURIComponent(at)}` : ""}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const time = min => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ""}`.trim());
const minutes = ids => ids.reduce((sum, id) => sum + page(id).minutes, 0);
const courseTitle = (group, course) => (course.title === group.title && group.courses.length > 1 ? "General" : course.title);
const badge = p => (p.status ? `<span class="badge" title="${esc(STATUS[p.status])}">${esc(p.status)}</span>` : "");

// -- Markdown -----------------------------------------------------------------------

const scratch = document.createElement("template");
const plain = md => { scratch.innerHTML = marked.parseInline(md); return scratch.content.textContent; };

function slugger() { // GitHub's heading anchors, the rule scripts/gen_wiki_nav.py implements
  const taken = {};
  return text => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-");
    let slug = base;
    while (slug in taken) slug = `${base}-${++taken[base]}`;
    taken[slug] = 0;
    return slug;
  };
}

// One step per "##" heading. A "##" section that holds exercises or numbered steps also gives each of its "###" its own step.
function toSteps(md) {
  const text = md.replace(/<!-- BEGIN GENERATED PAGE CONTENTS[\s\S]*?END GENERATED PAGE CONTENTS -->/, "");
  const tokens = marked.lexer(text);
  const slug = slugger();
  const splitting = new Set();
  let section = null;
  for (const t of tokens) {
    if (t.type !== "heading") continue;
    t.plain = plain(t.text);
    t.slug = slug(t.plain);
    if (t.depth <= 2) section = t;
    else if (t.depth === 3 && /^(Exercise|Lab|Step)\b/.test(t.plain)) splitting.add(section);
  }
  const steps = [{ title: "Introduction", slug: "", tokens: [], slugs: [] }];
  let title = "";
  section = null;
  for (const t of tokens) {
    if (t.type === "heading") {
      if (t.depth === 1 && !title) { title = t.plain; steps[0].slugs.push(t.slug); continue; }
      if (t.depth === 2) section = t;
      if (t.depth === 2 || (t.depth === 3 && splitting.has(section))) {
        steps.push({ title: t.plain, slug: t.slug, tokens: [], slugs: [], sub: t.depth === 3 });
      }
      steps.at(-1).slugs.push(t.slug);
    }
    steps.at(-1).tokens.push(t);
  }
  if (steps.length > 1 && !steps[0].tokens.some(t => t.type !== "space" && !(t.type === "html" && t.text.startsWith("<!--")))) {
    steps[1].slugs.unshift(...steps[0].slugs);
    steps.shift();
  }
  return { title, steps };
}

// Where a link in a page leads inside the app; null keeps it as an outside link.
function resolve(link, path) {
  const base = `${REPO}/blob/main/${path}`;
  let url;
  try { url = new URL(link, base); } catch { return null; }
  if (!url.href.startsWith(REPO + "/")) return null;
  const at = decodeURIComponent(url.hash.slice(1));
  const wiki = url.pathname.match(/\/wiki(?:\/([\w-]+))?\/?$/);
  const target = wiki ? `docs/wiki/${wiki[1] || "Home"}.md` : decodeURIComponent(url.href.split("#")[0].slice(`${REPO}/blob/main/`.length));
  if (!wiki && !url.href.startsWith(`${REPO}/blob/main/`)) return null;
  const id = target.match(/^docs\/wiki\/([\w-]+)\.md$/)?.[1];
  if (id) return page(id) ? { hash: href(id, at) } : null;
  if (!catalog.files.includes(target)) return null;
  return target.endsWith(".md") ? { hash: `#/doc/${target}${at ? `?at=${encodeURIComponent(at)}` : ""}` } : { file: target };
}

function highlight(code, lang) {
  if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(code.textContent, { language: lang }).value;
}

const LOOP = /^(Predict|Do|Check|Undo)( \([^)]+\))?\.$/; // "Do." and "Do (Bash)." alike

function render(tokens, path, slugs = []) {
  scratch.innerHTML = DOMPurify.sanitize(marked.parser(tokens));
  const root = document.createElement("div");
  root.className = "prose";
  root.append(document.importNode(scratch.content, true));
  $$("h1,h2,h3,h4,h5,h6", root).filter(h => !h.closest("blockquote,li")).forEach((h, i) => { h.id = slugs[i] ?? ""; h.tabIndex = -1; });
  for (const a of $$("a[href]", root)) {
    const to = resolve(a.getAttribute("href"), path);
    if (to?.hash) a.setAttribute("href", to.hash);
    else {
      try { a.href = new URL(a.getAttribute("href"), `${REPO}/blob/main/${path}`).href; } catch { a.removeAttribute("href"); }
      if (to?.file) a.dataset.file = to.file;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  }
  for (const img of $$("img", root)) {
    img.src = new URL(img.getAttribute("src"), RAW + path).href;
    img.loading = "lazy";
    if (img.closest("a")) continue;
    const a = Object.assign(document.createElement("a"), { href: img.src, target: "_blank", rel: "noopener noreferrer", className: "zoom", title: "Open the full-size picture" });
    img.replaceWith(a);
    a.append(img);
  }
  for (const pre of $$("pre", root)) {
    const code = $("code", pre);
    if (!code) continue;
    const lang = code.className.match(/language-(\S+)/)?.[1] || "";
    highlight(code, lang);
    pre.tabIndex = 0;
    const box = document.createElement("div");
    box.className = "code";
    box.innerHTML = `<div class="code-bar"><span>${esc(lang || "text")}</span><button type="button" data-act="copy">Copy</button></div>`;
    pre.replaceWith(box);
    box.append(pre);
  }
  for (const table of $$("table", root)) {
    const box = Object.assign(document.createElement("div"), { className: "table", tabIndex: 0 });
    table.replaceWith(box);
    box.append(table);
  }
  for (const strong of $$("p > strong:first-child, li > strong:first-child", root)) {
    const kind = strong.previousSibling ? null : strong.textContent.match(LOOP);
    if (kind) strong.className = `loop ${kind[1].toLowerCase()}`;
  }
  for (const quote of $$("blockquote", root)) {
    if (/^\s*Status\b/.test(quote.textContent)) quote.className = "status";
    else if (/^\s*Prerequisites\b/.test(quote.textContent)) quote.className = "prereq";
  }
  return root;
}

async function fetchText(path) {
  const res = await fetch(RAW + path.split("/").map(encodeURIComponent).join("/"));
  if (!res.ok) throw new Error(`${path} did not load (${res.status}).`);
  return res.text();
}

// -- shared pieces --------------------------------------------------------------------

const icon = {
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
  theme: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10Z"/></svg>',
  bench: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/></svg>',
  flask: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M7.5 15h9"/></svg>',
  book: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3ZM5 17a3 3 0 0 1 3-3h11"/></svg>',
};
const mark = '<span class="mark" aria-hidden="true"><i></i><i></i></span>';
const tools = `
  <button type="button" class="icon" data-act="search" aria-label="Search" title="Search ( / )">${icon.search}</button>
  <button type="button" class="icon" data-act="theme" aria-label="Switch light or dark" title="Switch light or dark">${icon.theme}</button>`;
const topbar = () => `
  <header class="top"><div class="wrap">
    <a class="brand" href="#/">${mark} Clouds Against Humanity</a>
    <nav aria-label="Main"><a href="#/">Learn</a><a href="${href("Reading-Order")}">Reading order</a><a href="${href("Glossary")}">Glossary</a></nav>
    <div class="tools">${tools}</div>
  </div></header>`;
const card = (text, color, tag = "div") => `<${tag} class="card ${color}" ${tag === "div" ? 'aria-hidden="true"' : ""}><b>${esc(text)}</b><small>${mark} Clouds Against Humanity</small></${tag}>`;
const bar = (done, total) => `<div class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><i style="width:${(100 * done) / total}%"></i></div>`;

function labRow(id) {
  const p = page(id);
  const begun = !state.done[id] && state.at[id] !== undefined;
  return `<li class="lab"><a href="${href(id, state.at[id])}">
      ${p.exercises ? icon.flask : icon.book}
      <span><strong>${esc(p.title)}</strong><small>${esc(p.desc)}</small></span></a>
    ${badge(p)}<span class="meta">${p.exercises ? `${plural(p.exercises, "exercise")}, ` : ""}${time(p.minutes)}${begun ? ", in progress" : ""}</span>
    <input type="checkbox" data-done="${id}" ${state.done[id] ? "checked" : ""} aria-label="Completed: ${esc(p.title)}"></li>`;
}

function syllabus(ids) { // the pages of a series stay together, as in the wiki sidebar
  let html = "";
  for (let i = 0; i < ids.length; i++) {
    const series = page(ids[i]).series;
    let end = i + 1;
    while (series && end < ids.length && page(ids[end]).series === series) end++;
    if (end - i > 1) {
      html += `<li class="series"><h4>${esc(series)} <small>${plural(end - i, "page")}</small></h4><ul>${ids.slice(i, end).map(labRow).join("")}</ul></li>`;
      i = end - 1;
    } else html += labRow(ids[i]);
  }
  return `<ul class="syllabus">${html}</ul>`;
}

// -- views ------------------------------------------------------------------------------

function showHome() {
  const next = page(state.last) && !state.done[state.last] ? state.last : pagesOf(groups.core).find(id => !state.done[id]);
  const all = Object.keys(catalog.pages);
  app.className = "";
  app.innerHTML = `${topbar()}
  <main>
    <section class="hero"><div class="wrap">
      <div>
        <h1>Learn the cloud by building one that nobody can reach</h1>
        <p>${all.length} lessons on cloud, networking, security and privacy, in the order the wiki teaches them. Free, with unverified drafts marked.</p>
        ${next ? `<div class="resume"><span><small>${state.last === next ? "Continue where you stopped" : "Next on the core path"}</small><strong>${esc(page(next).title)}</strong></span>
          <a class="btn" href="${href(next, state.at[next])}">${state.last === next ? "Continue" : "Start learning"}</a></div>` : ""}
      </div>
      <div class="hand">${card("Nothing in it listens on ________.", "black")}${card("the public internet", "white")}</div>
    </div></section>
    <section class="wrap">
      <h2>Learning paths</h2>
      <div class="paths">${catalog.groups.map(g => {
        const ids = pagesOf(g);
        return `<a class="path" href="#/path/${g.id}">${card(g.title, "black", "span")}
          <span class="path-meta">${plural(ids.length, "lab")}, ${time(minutes(ids))}</span>${bar(doneIn(ids), ids.length)}</a>`;
      }).join("")}</div>
    </section>
    <section class="wrap">
      <h2>Not sure where to start?</h2>
      <ul class="readers">${catalog.readers.map(r => `<li><a href="${href(r.page)}"><span>${esc(r.who)}</span><strong>${esc(page(r.page).title)}</strong></a></li>`).join("")}</ul>
    </section>
  </main>
  ${footer()}`;
}

const footer = () => `<footer class="foot"><div class="wrap">Lessons by <a href="${REPO}">ChiefGyk3D</a>, Apache License 2.0. This reader is an independent interface to them. Your progress and notes stay in this browser.</div></footer>`;

function showPath(id) {
  const group = groups[id];
  if (!group) return showError("There is no learning path with that name.");
  const ids = pagesOf(group);
  const done = doneIn(ids);
  const next = ids.find(p => !state.done[p]);
  const openCourse = group.courses.find(c => c.pages.includes(next));
  app.className = "";
  app.innerHTML = `${topbar()}
  <main>
    <section class="path-hero"><div class="wrap">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="#/">Learn</a> <span>${esc(group.title)}</span></nav>
      <h1>${esc(group.title)}</h1>
      ${group.about ? `<p>${esc(group.about[0].toUpperCase() + group.about.slice(1))}.</p>` : ""}
      <p class="facts">${group.courses.length > 1 ? `${plural(group.courses.length, "course")}, ` : ""}${plural(ids.length, "lab")}, about ${time(minutes(ids))} of reading</p>
      <div class="resume"><span><small>${done ? "Next lab" : "First lab"}</small><strong>${next ? esc(page(next).title) : "Path complete"}</strong></span>
        ${next ? `<a class="btn" href="${href(next, state.at[next])}">${done ? "Continue" : "Start learning"}</a>` : ""}</div>
    </div></section>
    <div class="wrap columns">
      <div class="timeline">${group.courses.map(c => `
        <section class="course ${doneIn(c.pages) === c.pages.length ? "complete" : ""}">
          <div class="course-head">${card(courseTitle(group, c), "white")}
            <div><h2>${esc(courseTitle(group, c))}</h2>
              <p class="meta">${plural(c.pages.length, "lab")}, ${time(minutes(c.pages))}</p>
              <p class="meta">Audience: ${esc([...new Set(c.pages.map(p => page(p).audience))].join(", "))}</p></div></div>
          ${bar(doneIn(c.pages), c.pages.length)}
          <details ${c === openCourse ? "open" : ""}><summary>Completed ${doneIn(c.pages)} of ${plural(c.pages.length, "lab")}</summary>${syllabus(c.pages)}</details>
        </section>`).join("")}
        ${id === "reference" ? `<section class="course"><h2>Repository documents</h2><ul class="syllabus">${catalog.links.map(l => {
          const to = resolve(l.url, "README.md");
          return `<li class="lab"><a href="${esc(to?.hash || l.url)}">${icon.book}<span><strong>${esc(l.title)}</strong><small>${esc(l.desc)}</small></span></a></li>`;
        }).join("")}</ul></section>` : ""}
      </div>
      <aside>
        <section class="panel"><h2>Your progress</h2><p class="meta">${done} of ${plural(ids.length, "lab")} completed</p>
          <div class="dots">${ids.map((p, i) => `<a href="${href(p, state.at[p])}" class="${state.done[p] ? "done" : state.at[p] !== undefined ? "begun" : ""}" title="${esc(page(p).title)}" aria-label="${esc(page(p).title)}${state.done[p] ? ", completed" : ""}">${i + 1}</a>`).join("")}</div></section>
        <section class="panel"><h2>Other paths</h2><ul class="others">${catalog.groups.filter(g => g !== group).map(g => `<li><a href="#/path/${g.id}">${esc(g.title)}</a></li>`).join("")}</ul></section>
      </aside>
    </div>
  </main>${footer()}`;
}

function showError(message) {
  app.className = "";
  app.innerHTML = `${topbar()}<main class="wrap error"><h1>That page did not open</h1><p>${esc(message)}</p><a class="btn" href="#/">Back to all paths</a></main>`;
}

let visit = 0;
async function showLab(path, id, at) {
  const mine = ++visit;
  if (lab?.path !== path) {
    let md;
    try { md = await fetchText(path); } catch (err) { if (mine === visit) { lab = null; showError(err.message); } return; }
    if (mine !== visit) return; // a newer click won
    lab = { id, path, ...toSteps(md) };
    lab.name = id ? page(id).title : lab.title || path;
    files = null;
    drawLab();
  }
  let index = lab.steps.findIndex(s => s.slugs.includes(at));
  if (index < 0) index = 0;
  lab.index = index;
  if (id) {
    state.last = id;
    state.at[id] = lab.steps[index].slug;
    save();
  }
  drawStep(at);
}

function drawLab() {
  const group = lab.id ? groups[page(lab.id).group] : null;
  const ids = group ? pagesOf(group) : [];
  app.className = "lab-view";
  app.innerHTML = `
  <header class="lab-top">
    <a class="brand" href="#/" aria-label="All learning paths">${mark}</a>
    <div class="where">${group ? `<a href="#/path/${group.id}">${esc(group.title)}</a>
      <select id="switch" aria-label="Lab in this path">${group.courses.map(c => `<optgroup label="${esc(courseTitle(group, c))}">${c.pages.map(p => `<option value="${p}" ${p === lab.id ? "selected" : ""}>${ids.indexOf(p) + 1}. ${esc(page(p).title)}</option>`).join("")}</optgroup>`).join("")}</select>` : `<span>${esc(lab.path)}</span>`}</div>
    <div class="tools">${tools}<button type="button" class="icon" data-act="bench" aria-label="Show or hide the workbench" title="Show or hide the workbench">${icon.bench}</button></div>
  </header>
  <main class="lab-main" style="--split:${state.split}%">
    <section class="sheet" aria-label="Instructions">
      <div class="sheet-head"><details class="stepper"><summary></summary><ol></ol></details>
        <button type="button" class="btn ghost small" data-act="whole"></button></div>
      <div class="bar"><i></i></div>
      <article id="step" tabindex="-1"></article>
      <div class="sheet-foot"></div>
    </section>
    <div class="grip" role="separator" aria-orientation="vertical" aria-label="Resize the panes" aria-valuemin="35" aria-valuemax="75" aria-valuenow="${state.split}" tabindex="0"></div>
    <section class="bench" aria-label="Workbench">
      <div class="tabs" role="tablist">${["commands", "files", "notes", "glossary"].map(t => `<button type="button" role="tab" id="tab-${t}" aria-controls="panel" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
      <div id="panel" role="tabpanel"></div>
    </section>
  </main>`;
}

const stepHref = step => (lab.id ? href(lab.id, step.slug) : `#/doc/${lab.path}${step.slug ? `?at=${encodeURIComponent(step.slug)}` : ""}`);

function drawStep(at) {
  const { steps, index } = lab;
  const step = steps[index];
  document.title = `${lab.name} | Clouds Against Humanity labs`;
  document.body.classList.toggle("no-bench", !state.bench);
  $(".stepper").open = false;
  $(".stepper summary").innerHTML = state.whole ? `Whole page, ${plural(steps.length, "step")}` : `<b>Step ${index + 1} of ${steps.length}</b> ${esc(step.title)}`;
  $(".stepper ol").innerHTML = steps.map((s, i) => `<li class="${s.sub ? "sub" : ""}"><a href="${stepHref(s)}" ${i === index ? 'aria-current="step"' : ""}>${esc(s.title)}</a></li>`).join("");
  $('[data-act="whole"]').textContent = state.whole ? "Show one step" : "Show whole page";
  $(".sheet > .bar i").style.width = `${state.whole ? 100 : (100 * (index + 1)) / steps.length}%`;

  const article = $("#step");
  const p = lab.id && page(lab.id);
  article.replaceChildren();
  if (index === 0 || state.whole) {
    article.insertAdjacentHTML("beforeend", `<header class="lab-title"><h1>${esc(lab.title || lab.name)}</h1>${p ? `<p class="meta">${badge(p)} ${time(p.minutes)}${p.exercises ? `, ${plural(p.exercises, "exercise")}` : ""}, audience: ${esc(p.audience)}</p>` : ""}</header>`);
  }
  for (const s of state.whole ? steps : [step]) {
    // The H1 is drawn above, so its slug is not matched to a heading in the body.
    article.append(render(s.tokens, lab.path, s.tokens.filter(t => t.type === "heading").map(t => t.slug)));
  }
  drawFoot();
  drawBench();
  const target = at && document.getElementById(at);
  if (target && (state.whole || at !== step.slug)) target.scrollIntoView();
  else article.scrollTop = 0;
  (target || article).focus({ preventScroll: true });
}

function drawFoot() {
  const { steps, index } = lab;
  const last = state.whole || index === steps.length - 1;
  const back = !state.whole && index > 0 ? `<a class="btn ghost" href="${stepHref(steps[index - 1])}">Back</a>` : "<span></span>";
  let forward = "";
  if (!last) forward = `<a class="btn" href="${stepHref(steps[index + 1])}">Continue</a>`;
  else if (lab.id) forward = `<button type="button" class="btn go" data-act="complete">${state.done[lab.id] ? (nextLab() ? "Next lab" : "Back to the path") : "Complete lab"}</button>`;
  $(".sheet-foot").innerHTML = back + forward;
}

function nextLab() {
  const ids = pagesOf(groups[page(lab.id).group]);
  return ids[ids.indexOf(lab.id) + 1];
}

// -- workbench ---------------------------------------------------------------------------

const blocksOf = step => {
  const found = [];
  marked.walkTokens(step.tokens, t => {
    const lang = t.type === "code" ? (t.lang || "").split(/\s/)[0] : "";
    if (lang && !["text", "mermaid", "markdown"].includes(lang)) found.push({ lang, text: t.text });
  });
  return found;
};

function drawBench() {
  for (const t of $$("[data-tab]")) {
    t.setAttribute("aria-selected", t.dataset.tab === state.tab);
    t.tabIndex = t.dataset.tab === state.tab ? 0 : -1;
  }
  const panel = $("#panel");
  panel.setAttribute("aria-labelledby", `tab-${state.tab}`);
  panel.className = state.tab;
  ({ commands: drawCommands, files: drawFiles, notes: drawNotes, glossary: drawGlossary })[state.tab](panel);
}

function drawCommands(panel) {
  const blocks = (state.whole ? lab.steps : [lab.steps[lab.index]]).flatMap(blocksOf);
  if (!blocks.length) {
    const counts = lab.steps.map(s => blocksOf(s).length);
    panel.innerHTML = counts.some(Boolean)
      ? `<div class="hint"><span>This step has no commands. The ones in this lab:</span></div>
        <ul class="outline">${lab.steps.map((s, i) => (counts[i] ? `<li><a href="${stepHref(s)}"><span>${esc(s.title)}</span><small>${plural(counts[i], "block")}</small></a></li>` : "")).join("")}</ul>`
      : '<div class="empty"><p>This lab is reading only, so there is nothing to run. Notes and Glossary work here too.</p></div>';
    return;
  }
  const shells = ["bash", "powershell"];
  const both = shells.every(s => blocks.some(b => b.lang === s));
  const shown = both && state.shell ? blocks.filter(b => !shells.includes(b.lang) || b.lang === state.shell) : blocks;
  panel.innerHTML = `<div class="hint"><span>Copy these into your own terminal. Nothing runs here.</span>
      ${both ? `<select id="shell" aria-label="Shell"><option value="">Both shells</option>${shells.map(s => `<option value="${s}" ${s === state.shell ? "selected" : ""}>${s === "bash" ? "Bash only" : "PowerShell only"}</option>`).join("")}</select>` : ""}</div>
    ${shown.map(b => `<div class="code"><div class="code-bar"><span>${esc(b.lang)}</span><button type="button" data-act="copy">Copy</button></div><pre tabindex="0"><code>${esc(b.text)}</code></pre></div>`).join("")}`;
  $$("code", panel).forEach((code, i) => highlight(code, shown[i].lang));
}

function treeHtml(paths) {
  const dirs = new Map();
  const here = [];
  for (const [full, rest] of paths) {
    const cut = rest.indexOf("/");
    if (cut < 0) here.push([full, rest]);
    else {
      const dir = rest.slice(0, cut);
      if (!dirs.has(dir)) dirs.set(dir, []);
      dirs.get(dir).push([full, rest.slice(cut + 1)]);
    }
  }
  return `<ul>${[...dirs].map(([dir, inner]) => `<li><details><summary>${esc(dir)}</summary>${treeHtml(inner)}</details></li>`).join("")}${here.map(([full, name]) => `<li><button type="button" data-file="${esc(full)}">${esc(name)}</button></li>`).join("")}</ul>`;
}

async function drawFiles(panel) {
  if (!files) {
    panel.innerHTML = `<div class="hint"><span>The repository these labs describe.</span></div><div class="tree">${treeHtml(catalog.files.map(f => [f, f]))}</div>`;
    return;
  }
  const path = files;
  panel.innerHTML = `<div class="hint"><button type="button" class="btn ghost small" data-act="tree">All files</button><span class="file-name">${esc(path)}</span>
    ${path.endsWith(".md") ? `<a class="btn ghost small" href="#/doc/${esc(path)}">Read as a page</a>` : ""}</div><div class="code"><div class="code-bar"><span>${esc(path.split("/").pop())}</span><button type="button" data-act="copy">Copy</button></div><pre tabindex="0"><code>Loading</code></pre></div>`;
  const code = $("code", panel);
  try {
    code.textContent = await fetchText(path);
    highlight(code, path.split(".").pop());
  } catch (err) { code.textContent = err.message; }
}

function drawNotes(panel) {
  panel.innerHTML = `<label for="notes">Notes for ${esc(lab.name)}</label>
    <textarea id="notes" placeholder="Write your prediction before you run the exercise, then what really happened."></textarea>
    <p class="meta">Saved in this browser only. Do not paste passwords, tokens or keys.</p>`;
  $("#notes").value = state.notes[lab.path] || "";
}

async function drawGlossary(panel) {
  panel.innerHTML = `<label for="term">Look up a word or acronym</label><input type="search" id="term" autocomplete="off"><div id="terms"><p class="meta">Loading the glossary</p></div>`;
  try {
    glossary ??= (await Promise.all(Object.keys(catalog.pages).filter(id => id.startsWith("Glossary-")).map(id => fetchText(`docs/wiki/${id}.md`))))
      .flatMap(md => [...md.matchAll(/^\| (\*\*.+?) \| (.+) \|\s*$/gm)].map(m => ({ term: plain(m[1]), meaning: m[2].replaceAll("\\|", "|") })));
  } catch (err) { if ($("#terms")) $("#terms").textContent = err.message; return; }
  drawTerms();
}

function drawTerms() {
  const box = $("#terms");
  if (!box) return;
  const q = $("#term").value.trim().toLowerCase();
  const rank = t => { const s = t.term.toLowerCase(); return s === q ? 0 : s.startsWith(q) ? 1 : s.includes(q) ? 2 : 3; };
  const hits = q ? glossary.filter(t => rank(t) < 3).sort((a, b) => rank(a) - rank(b)) : [];
  box.innerHTML = q ? (hits.length ? "" : '<p class="meta">No term matches. Try a shorter word.</p>') : `<p class="meta">${glossary.length} terms.</p>`;
  for (const t of hits.slice(0, 30)) {
    const item = document.createElement("div");
    item.className = "term";
    item.innerHTML = `<h3>${esc(t.term)}</h3>`;
    item.append(render(marked.lexer(t.meaning), "docs/wiki/Glossary.md"));
    box.append(item);
  }
}

// -- search -------------------------------------------------------------------------------

function drawResults() {
  const words = $("#q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const box = $("#results");
  if (!words.length) { box.innerHTML = '<p class="meta">Type a topic, a tool or an acronym.</p>'; return; }
  const has = s => words.every(w => s.toLowerCase().includes(w));
  const hits = Object.entries(catalog.pages).map(([id, p]) => {
    const heads = p.headings.filter(h => has(h[1])).slice(0, 4);
    const score = has(p.title) ? 3 : has(`${p.title} ${p.desc}`) ? 2 : heads.length ? 1 : 0;
    return { id, p, heads, score };
  }).filter(h => h.score).sort((a, b) => b.score - a.score).slice(0, 40);
  box.innerHTML = hits.length ? `<ul>${hits.map(({ id, p, heads }) => `<li><a href="${href(id)}"><strong>${esc(p.title)}</strong> <small>${esc(groups[p.group].title)}</small></a>
    ${heads.map(h => `<a class="sub" href="${href(id, h[2])}">${esc(plain(h[1]))}</a>`).join("")}</li>`).join("")}</ul>` : '<p class="meta">Nothing matches in titles, descriptions or headings. Try fewer words.</p>';
}

function openSearch() {
  $("#search").showModal();
  $("#q").select();
  drawResults();
}

// -- events ---------------------------------------------------------------------------------

const actions = {
  search: openSearch,
  theme() { state.theme = isDark() ? "light" : "dark"; save(); applyTheme(); },
  bench() { state.bench = !state.bench; save(); document.body.classList.toggle("no-bench", !state.bench); },
  whole() { state.whole = !state.whole; save(); drawStep(lab.steps[lab.index].slug); },
  tree() { files = null; drawBench(); },
  complete() {
    const next = nextLab();
    state.done[lab.id] = true;
    save();
    location.hash = next ? href(next, state.at[next]) : `#/path/${page(lab.id).group}`;
  },
  async copy(button) {
    const text = $("pre", button.closest(".code")).textContent;
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; } catch { button.textContent = "Select and copy by hand"; }
    setTimeout(() => { button.textContent = "Copy"; }, 1500);
  },
};

document.addEventListener("click", e => {
  const stepper = $(".stepper[open]");
  if (stepper && !stepper.contains(e.target)) stepper.open = false;
  if (e.target.closest("#results a")) $("#search").close();
  const act = e.target.closest("[data-act]");
  if (act) return actions[act.dataset.act](act);
  const tab = e.target.closest("[data-tab]");
  if (tab) { state.tab = tab.dataset.tab; save(); return drawBench(); }
  const file = e.target.closest("[data-file]");
  if (file && lab && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    files = file.dataset.file;
    state.tab = "files";
    state.bench = true;
    save();
    document.body.classList.remove("no-bench");
    return drawBench();
  }
  // On a small screen the workbench covers the lesson, so a link inside it has to uncover the page it opens.
  if (innerWidth <= 900 && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.target.closest('#panel a[href^="#/"]')) { state.bench = false; save(); }
  // The hash does not change when the reader clicks the step already open, so no route event fires.
  const same = e.target.closest('a[href^="#/"]');
  if (same && same.getAttribute("href") === location.hash) route();
});

document.addEventListener("toggle", e => {
  if (e.target.matches(".stepper[open]")) $("[aria-current]", e.target).scrollIntoView({ block: "center" });
}, true);

document.addEventListener("input", e => {
  if (e.target.id === "q") drawResults();
  if (e.target.id === "term" && glossary) drawTerms();
  if (e.target.id === "notes") { state.notes[lab.path] = e.target.value; save(); }
});

document.addEventListener("change", e => {
  if (e.target.id === "switch") location.hash = href(e.target.value, state.at[e.target.value]);
  if (e.target.id === "shell") { state.shell = e.target.value; save(); drawBench(); }
  const id = e.target.dataset?.done;
  if (id) {
    if (e.target.checked) state.done[id] = true; else delete state.done[id];
    save();
    const open = $$(".course details").map(d => d.open), y = scrollY;
    route();
    $$(".course details").forEach((d, i) => { d.open = open[i]; });
    scrollTo(0, y);
    $(`[data-done="${id}"]`)?.focus({ preventScroll: true });
  }
});

document.addEventListener("keydown", e => {
  if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.target.closest("input,textarea,select") && !$("#search").open) { e.preventDefault(); openSearch(); }
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (move && e.target.matches(".grip")) setSplit(state.split + move * 2);
  if (move && e.target.matches("[role=tab]")) {
    const tabs = $$("[role=tab]");
    const to = tabs[(tabs.indexOf(e.target) + move + tabs.length) % tabs.length];
    to.click();
    to.focus();
  }
});

function setSplit(value) {
  state.split = Math.round(Math.min(75, Math.max(35, value)));
  $(".lab-main").style.setProperty("--split", `${state.split}%`);
  $(".grip").setAttribute("aria-valuenow", state.split);
  save();
}
document.addEventListener("pointerdown", e => {
  if (!e.target.matches(".grip")) return;
  e.target.setPointerCapture(e.pointerId);
  const box = $(".lab-main").getBoundingClientRect();
  e.target.onpointermove = m => setSplit((100 * (m.clientX - box.left)) / box.width);
  e.target.onpointerup = e.target.onpointercancel = () => { e.target.onpointermove = null; };
});

// -- routing ----------------------------------------------------------------------------------

function route() {
  const [path, query] = location.hash.slice(2).split("?");
  const at = new URLSearchParams(query).get("at") || "";
  const [kind, ...rest] = path.split("/");
  const id = rest.join("/");
  if (kind === "lab" && page(id)) return showLab(`docs/wiki/${id}.md`, id, at);
  if (kind === "doc" && id.endsWith(".md") && catalog.files.includes(id)) return showLab(id, "", at);
  visit++;
  lab = null;
  document.title = "Clouds Against Humanity labs";
  if (kind === "path") showPath(id);
  else if (!kind) showHome();
  else showError("The address does not match a lab, a path or a document in this repository.");
}

async function start() {
  applyTheme();
  addEventListener("storage", pull);
  addEventListener("pageshow", pull); // a page restored by the Back button missed the storage events
  try {
    if (!window.marked || !window.DOMPurify || !window.hljs) throw new Error("The Markdown libraries did not load from cdn.jsdelivr.net. Check your connection, then reload.");
    hljs.registerAliases(["hcl", "terraform", "tf", "rego", "promql", "nft", "example", "conf"], { languageName: "ini" });
    hljs.registerAliases(["tftpl"], { languageName: "yaml" });
    catalog = JSON.parse(await fetchText("webapp/catalog.json"));
  } catch (err) {
    app.innerHTML = `<main class="wrap error"><h1>The labs did not load</h1><p>${esc(err.message)}</p></main>`;
    return;
  }
  groups = Object.fromEntries(catalog.groups.map(g => [g.id, g]));
  addEventListener("hashchange", () => { route(); if (!lab) scrollTo(0, 0); });
  route();
}
start();
