// Turns README.md + days/*.md into a static website in ./site
// Run: node build.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { marked } from "marked";

const ROOT = new URL("./", import.meta.url);
const OUT = new URL("./site/", ROOT);
const REPO = "https://github.com/jerry5379/fullstack-ai-roadmap";

const PHASES = [
  [1, 7, "🌐 Web foundations"],
  [8, 14, "🐍 Python + TypeScript"],
  [15, 20, "⚛️ React + Next.js"],
  [21, 28, "🗄️ Backend + databases"],
  [29, 35, "🚀 DevOps"],
  [36, 47, "🤖 AI engineering"],
  [48, 55, "🏛️ System design"],
  [56, 60, "🎓 Capstone"],
];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slug = (s) =>
  s.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

// ---- read day files ----
const dayDir = new URL("./days/", ROOT);
const days = existsSync(dayDir)
  ? readdirSync(dayDir)
      .filter((f) => /^day-\d\d\.md$/.test(f))
      .sort()
      .map((f) => {
        const md = readFileSync(new URL(f, dayDir), "utf8");
        const n = Number(f.slice(4, 6));
        const h1 = (md.match(/^#\s+(.+)$/m) || [, `Day ${n}`])[1].trim();
        const title = h1.replace(/^Day\s+\d+\s*[—–-]\s*/, "");
        return { n, file: f, md, title, href: `days/day-${String(n).padStart(2, "0")}.html` };
      })
  : [];

// Every day must exist: never publish a "coming soon" placeholder.
const missing = Array.from({ length: 60 }, (_, i) => i + 1).filter((n) => !days.some((d) => d.n === n));
if (missing.length) {
  console.error(`Missing lessons for day(s): ${missing.join(", ")}`);
  process.exit(1);
}

// ---- quiz bank for the game layer (Check yourself questions) ----
const phaseOf = (n) => PHASES.findIndex(([a, b]) => n >= a && n <= b);
function shortAnswer(a) {
  const parts = a.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z(`*"])/);
  let out = "";
  for (const p of parts) {
    if (out && (out + " " + p).length > 230) break;
    out = out ? out + " " + p : p;
    if (out.length >= 90) break;
  }
  if (out.length > 260) {
    out = out.slice(0, 250).replace(/\s+\S*$/, "") + "…";
    if ((out.match(/`/g) || []).length % 2) out = out.replace(/`([^`]*)$/, "$1");
  }
  return out;
}
const QUIZ = [];
for (const d of days) {
  const m = d.md.match(/^## Check yourself\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m);
  if (!m) continue;
  for (const chunk of m[1].split("</details>")) {
    const k = chunk.indexOf("<details><summary>Answer</summary>");
    if (k < 0) continue;
    const before = chunk.slice(0, k);
    const qm = before.match(/(?:^|\n)\s*\d+\.\s+([\s\S]*)$/);
    const q = (qm ? qm[1] : before).trim();
    const a = chunk.slice(k + "<details><summary>Answer</summary>".length).trim();
    if (!q || !a || q.includes("```") || q.length > 420) continue;
    QUIZ.push({ d: d.n, p: phaseOf(d.n), q: marked.parseInline(q), a: marked.parseInline(shortAnswer(a)) });
  }
}
const COURSE_JSON = JSON.stringify({
  phases: PHASES.map(([a, b, name]) => ({ a, b, name })),
  titles: Object.fromEntries(days.map((d) => [d.n, d.title])),
}).replace(/</g, "\\u003c");

// ---- markdown renderer ----
function render(md, { depthPrefix }) {
  // quiz answers: render their markdown (backticks, bold) and tag them so the game layer can find them
  md = md.replace(/<details><summary>Answer<\/summary>([\s\S]*?)<\/details>/g, (_, a) =>
    `<details class="qa"><summary>Answer</summary>${marked.parseInline(a.trim())}</details>`);
  const r = new marked.Renderer();
  const toc = [];
  r.heading = function ({ tokens, depth }) {
    const text = this.parser.parseInline(tokens);
    const id = slug(text);
    if (depth === 2) toc.push({ id, text });
    return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${depth}>\n`;
  };
  r.code = function ({ text, lang }) {
    const l = (lang || "").split(/\s/)[0];
    if (l === "mermaid") return `<pre class="mermaid">${esc(text)}</pre>\n`;
    return `<div class="code"><button class="copy" type="button">Copy</button><pre><code class="language-${esc(l || "plaintext")}">${esc(text)}</code></pre></div>\n`;
  };
  r.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    let h = href || "";
    // internal markdown links -> html pages
    if (!/^[a-z]+:/i.test(h) && !h.startsWith("#")) {
      h = h.replace(/(^|\/)README\.md/, "$1index.html").replace(/\.md(#|$)/, ".html$1");
      if (/^(\.\/)?days\//.test(h)) h = depthPrefix + h.replace(/^\.\//, "");
      else if (/^day-\d\d\.html/.test(h)) h = depthPrefix + "days/" + h;
      else if (!/\.html/.test(h)) h = `${REPO}/blob/main/${h.replace(/^(\.\.?\/)+/, "")}`; // source files -> GitHub
    }
    const ext = /^https?:/.test(h) ? ' target="_blank" rel="noopener"' : "";
    return `<a href="${esc(h)}"${title ? ` title="${esc(title)}"` : ""}${ext}>${text}</a>`;
  };
  const html = marked.parse(md, { renderer: r, gfm: true });
  return { html, toc };
}

// ---- layout ----
function navHtml(prefix, current) {
  return PHASES.map(([a, b, name]) => {
    const items = [];
    for (let n = a; n <= b; n++) {
      const d = days.find((x) => x.n === n);
      const cls = ["nd", n === current ? "cur" : ""].join(" ").trim();
      items.push(`<a class="${cls}" data-nav-day="${n}" href="${prefix}${d.href}"><b>${n}</b>${esc(d.title)}</a>`);
    }
    const open = current >= a && current <= b ? " open" : current === 0 ? "" : "";
    return `<details${open}><summary>${name} <small>Days ${a}–${b}</small></summary>${items.join("")}</details>`;
  }).join("\n");
}

function page({ title, body, prefix, current, toc = [], prev, next, editPath, extraScript }) {
  const tocHtml = toc.length
    ? `<div class="toc"><strong>On this page</strong>${toc.map((t) => `<a href="#${t.id}">${t.text}</a>`).join("")}</div>`
    : "";
  const doneBox = current
    ? `<label class="donebox"><input type="checkbox" id="done" data-day="${current}"> I finished Day ${current} 🎉</label>`
    : "";
  const pn = current
    ? `<div class="pn">${prev ? `<a href="${prefix}${prev.href}">← Day ${prev.n}: ${esc(prev.title)}</a>` : "<span></span>"}${
        next ? `<a href="${prefix}${next.href}">Day ${next.n}: ${esc(next.title)} →</a>` : "<span></span>"
      }</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="60 days to full-stack + AI engineer + system architect + DevOps. Explained simply, built for real, shipped every day.">
<link rel="stylesheet" href="${prefix}assets/style.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/highlight.js@11/styles/github-dark.min.css">
</head>
<body>
<header>
  <button id="menu" aria-label="Open menu">☰</button>
  <a class="brand" href="${prefix}index.html">60 Days · Full-Stack + AI + DevOps</a>
  <a class="chip" href="${prefix}arcade.html" title="Your level, XP and streak (saved in this browser)"><span id="lvl">Lv 1</span><span class="xpbar"><i id="xpfill"></i></span><span id="streak">🔥 0</span></a>
  <div class="prog" title="Days finished"><div class="bar"><i id="fill"></i></div><span id="pct">0/60</span></div>
</header>
<div class="wrap">
  <nav id="nav"><a class="home" href="${prefix}index.html">🏠 Start here</a><a class="home" href="${prefix}arcade.html">🎮 Arcade &amp; badges</a>${navHtml(prefix, current)}</nav>
  <main>
    ${tocHtml}
    <article>${body}</article>
    ${doneBox}
    ${pn}
    <p class="edit"><a href="${REPO}/blob/main/${editPath}" target="_blank" rel="noopener">View / edit this page on GitHub</a></p>
  </main>
</div>
<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/highlight.min.js"></script>
<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/languages/dockerfile.min.js"></script>
<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11/build/languages/nginx.min.js"></script>
<script>window.COURSE=${COURSE_JSON};window.PREFIX=${JSON.stringify(prefix)};</script>
<script src="${prefix}assets/app.js"></script>${extraScript ? `\n<script src="${prefix}assets/${extraScript}"></script>` : ""}
<script type="module">
if (document.querySelector("pre.mermaid")) {
  const { default: mermaid } = await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs");
  mermaid.initialize({ startOnLoad: false, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default" });
  await mermaid.run({ querySelector: "pre.mermaid" });
}
</script>
</body>
</html>`;
}

// ---- build ----
rmSync(OUT, { recursive: true, force: true });
mkdirSync(new URL("./days/", OUT), { recursive: true });
mkdirSync(new URL("./assets/", OUT), { recursive: true });
writeFileSync(new URL("./assets/style.css", OUT), readFileSync(new URL("./web/style.css", ROOT)));
writeFileSync(new URL("./assets/app.js", OUT), readFileSync(new URL("./web/app.js", ROOT)));
writeFileSync(new URL("./assets/arcade.js", OUT), readFileSync(new URL("./web/arcade.js", ROOT)));
writeFileSync(new URL("./assets/quiz.json", OUT), JSON.stringify(QUIZ));
writeFileSync(
  new URL("./arcade.html", OUT),
  page({
    title: "Arcade · 60 Days",
    body: `<h1>🎮 Arcade</h1><p>Play with everything you've learned. Every game uses the real "Check yourself" questions from the lessons, so playing <em>is</em> revising.</p><div id="arcade"><p>Loading games…</p></div>`,
    prefix: "",
    current: 0,
    editPath: "web/arcade.js",
    extraScript: "arcade.js",
  })
);

const home = render(readFileSync(new URL("./README.md", ROOT), "utf8"), { depthPrefix: "" });
writeFileSync(
  new URL("./index.html", OUT),
  page({ title: "60 Days to Full-Stack + AI Engineer + System Architect", body: `<div id="dash"></div>` + home.html, prefix: "", current: 0, editPath: "README.md" })
);

days.forEach((d, i) => {
  const { html, toc } = render(d.md, { depthPrefix: "../" });
  writeFileSync(
    new URL(`./${d.href}`, OUT),
    page({
      title: `Day ${d.n} — ${d.title} · 60 Days`,
      body: html,
      prefix: "../",
      current: d.n,
      toc,
      prev: days[i - 1],
      next: days[i + 1],
      editPath: `days/${d.file}`,
    })
  );
});

writeFileSync(new URL("./.nojekyll", OUT), "");
console.log(`Built site/: home + arcade + ${days.length} day pages, ${QUIZ.length} quiz questions`);
