// Course site behaviour + game layer (XP, levels, streaks, quests, badges).
// Everything is saved in this browser's localStorage; there is no account or server.
(() => {
  const C = window.COURSE || { phases: [], titles: {} };
  const P = window.PREFIX || "";
  const DONE_KEY = "roadmap60-done";
  const GAME_KEY = "roadmap60-game";
  const done = new Set(JSON.parse(localStorage.getItem(DONE_KEY) || "[]").map(String));
  const G = Object.assign(
    { xp: 0, got: {}, badges: {}, days: [], name: "", sound: true, quizRight: 0, copies: 0, arcadeBest: 0, bosses: {} },
    JSON.parse(localStorage.getItem(GAME_KEY) || "{}")
  );
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const save = () => localStorage.setItem(GAME_KEY, JSON.stringify(G));
  const saveDone = () => localStorage.setItem(DONE_KEY, JSON.stringify([...done]));

  // ---------- levels ----------
  const TITLES = ["Curious Beginner", "Intern", "Junior Dev", "Developer", "Full-Stack Dev", "Senior Dev",
    "AI Engineer", "DevOps Ninja", "Tech Lead", "Staff Engineer", "System Architect", "Legend"];
  const AVATARS = ["🐣", "🧑‍🎓", "🧑‍💻", "👩‍💻", "🦊", "🐉", "🤖", "🥷", "🧙", "🦅", "🏛️", "👑"];
  const xpFor = (lv) => 50 * lv * (lv - 1); // XP needed to reach level lv
  const levelOf = (xp) => { let lv = 1; while (xp >= xpFor(lv + 1)) lv++; return lv; };
  const rank = (lv) => Math.min(TITLES.length - 1, Math.floor((lv - 1) / 2));
  const levelInfo = () => {
    const lv = levelOf(G.xp), lo = xpFor(lv), hi = xpFor(lv + 1);
    return { lv, title: TITLES[rank(lv)], avatar: AVATARS[rank(lv)], into: G.xp - lo, need: hi - lo, pct: ((G.xp - lo) / (hi - lo)) * 100 };
  };

  // ---------- streak ----------
  const dayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function streak() {
    const set = new Set(G.days);
    const d = new Date();
    if (!set.has(dayStr(d))) d.setDate(d.getDate() - 1); // today not played yet: streak still alive from yesterday
    let n = 0;
    while (set.has(dayStr(d))) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function bestStreak() {
    const ds = [...new Set(G.days)].sort();
    let best = 0, run = 0, prev = null;
    for (const s of ds) {
      const t = new Date(s + "T00:00:00");
      run = prev && (t - prev) / 864e5 === 1 ? run + 1 : 1;
      best = Math.max(best, run); prev = t;
    }
    return best;
  }

  // ---------- badges ----------
  const phaseDone = (ph) => { for (let n = ph.a; n <= ph.b; n++) if (!done.has(String(n))) return false; return true; };
  const PHASE_EMOJI = ["🌐", "🐍", "⚛️", "🗄️", "🚀", "🤖", "🏛️", "🎓"];
  const BADGES = [
    { id: "hello", e: "👋", name: "Hello, World", how: "Earn your first XP", ok: () => G.xp > 0 },
    { id: "first-ship", e: "🚢", name: "First Ship", how: "Finish Day 1", ok: () => done.has("1") },
    { id: "streak3", e: "🔥", name: "On Fire", how: "3-day streak", ok: () => bestStreak() >= 3 },
    { id: "streak7", e: "☄️", name: "Unstoppable", how: "7-day streak", ok: () => bestStreak() >= 7 },
    { id: "streak30", e: "🌋", name: "Volcano", how: "30-day streak", ok: () => bestStreak() >= 30 },
    { id: "quiz10", e: "🧠", name: "Quiz Rookie", how: "10 quiz answers right", ok: () => G.quizRight >= 10 },
    { id: "quiz100", e: "🎯", name: "Sharpshooter", how: "100 quiz answers right", ok: () => G.quizRight >= 100 },
    { id: "quiz300", e: "🦉", name: "Wise Owl", how: "300 quiz answers right", ok: () => G.quizRight >= 300 },
    { id: "copy25", e: "📋", name: "Hands on Keyboard", how: "Copy 25 code blocks", ok: () => G.copies >= 25 },
    { id: "boss1", e: "⚔️", name: "Boss Slayer", how: "Beat any Arcade boss", ok: () => Object.keys(G.bosses).length >= 1 },
    { id: "boss8", e: "🏆", name: "Boss Rush", how: "Beat all 8 bosses", ok: () => Object.keys(G.bosses).length >= 8 },
    { id: "speed", e: "⚡", name: "Speed Demon", how: "Score 2,000 in Quick Fire", ok: () => G.arcadeBest >= 2000 },
    ...C.phases.map((ph, i) => ({ id: `phase${i}`, e: PHASE_EMOJI[i] || "⭐", name: `${ph.name.replace(/^\S+\s/, "")} cleared`, how: `Finish Days ${ph.a}–${ph.b}`, ok: () => phaseDone(ph) })),
    { id: "half", e: "🌗", name: "Halfway Hero", how: "Finish 30 days", ok: () => done.size >= 30 },
    { id: "grad", e: "🎓", name: "Graduate", how: "Finish all 60 days", ok: () => done.size >= 60 },
  ];
  function checkBadges() {
    for (const b of BADGES) if (!G.badges[b.id] && b.ok()) {
      G.badges[b.id] = dayStr(); save();
      toast(`${b.e} Badge unlocked: <b>${b.name}</b>`, "badge"); boom(60);
    }
  }

  // ---------- XP ----------
  function touchDay() { const t = dayStr(); if (!G.days.includes(t)) G.days.push(t); }
  function gain(xp, why) {
    const before = levelOf(G.xp);
    G.xp += xp; touchDay(); save();
    toast(`+${xp} XP · ${why}`);
    const after = levelOf(G.xp);
    if (after > before) {
      const li = levelInfo();
      toast(`${li.avatar} <b>Level ${after}!</b> You are now a <b>${li.title}</b>`, "level"); boom(160); sfx("level");
    }
    checkBadges(); paint();
  }
  // award once per key (so re-reading or re-clicking can't farm XP)
  function award(key, xp, why) {
    if (G.got[key]) return false;
    G.got[key] = xp; gain(xp, why); return true;
  }

  // ---------- feedback: toasts, confetti, sound ----------
  let toastBox;
  function toast(html, kind = "") {
    if (!toastBox) { toastBox = document.createElement("div"); toastBox.className = "toasts"; toastBox.setAttribute("aria-live", "polite"); document.body.append(toastBox); }
    const t = document.createElement("div");
    t.className = `toast ${kind ? "t-" + kind : ""}`; t.innerHTML = html; toastBox.append(t);
    setTimeout(() => t.classList.add("out"), kind ? 3800 : 1800);
    setTimeout(() => t.remove(), kind ? 4300 : 2300);
  }
  function boom(n = 120) {
    if (reduceMotion) return;
    const c = document.createElement("canvas");
    c.className = "confetti"; document.body.append(c);
    const ctx = c.getContext("2d"), W = (c.width = innerWidth), H = (c.height = innerHeight);
    const cols = ["#2f6fed", "#1a8f4c", "#f5a524", "#e5484d", "#8e4ec6", "#12a594"];
    const ps = Array.from({ length: n }, () => ({ x: W / 2 + (Math.random() - 0.5) * W * 0.4, y: H * 0.35, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4, r: Math.random() * 6 + 4, c: cols[(Math.random() * cols.length) | 0], a: Math.random() * 6 }));
    let f = 0;
    (function tick() {
      ctx.clearRect(0, 0, W, H);
      for (const p of ps) { p.vy += 0.45; p.x += p.vx; p.y += p.vy; p.a += 0.2; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * 0.6); ctx.restore(); }
      if (++f < 120) requestAnimationFrame(tick); else c.remove();
    })();
  }
  let actx;
  function sfx(kind) {
    if (!G.sound) return;
    try {
      actx ||= new (window.AudioContext || window.webkitAudioContext)();
      const notes = { good: [660, 880], bad: [220, 160], level: [523, 659, 784, 1046], hit: [440, 330] }[kind] || [440];
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + i * 0.09;
        o.type = kind === "bad" ? "sawtooth" : "triangle"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.18);
      });
    } catch {}
  }

  // ---------- header + nav ----------
  function paint() {
    $$("[data-nav-day]").forEach((a) => a.classList.toggle("done", done.has(a.dataset.navDay)));
    const pct = $("#pct"); if (pct) pct.textContent = `${done.size}/60`;
    const fill = $("#fill"); if (fill) fill.style.width = `${(done.size / 60) * 100}%`;
    const li = levelInfo();
    const lvl = $("#lvl"); if (lvl) lvl.textContent = `${li.avatar} Lv ${li.lv}`;
    const xf = $("#xpfill"); if (xf) xf.style.width = `${li.pct}%`;
    const st = $("#streak"); if (st) { const s = streak(); st.textContent = `🔥 ${s}`; st.classList.toggle("cold", s === 0); }
    document.dispatchEvent(new CustomEvent("game:paint"));
  }

  const nav = $("#nav");
  $("#menu")?.addEventListener("click", () => nav.classList.toggle("open"));
  nav?.addEventListener("click", (e) => { if (e.target.closest("a")) nav.classList.remove("open"); });
  nav?.querySelector(".cur")?.scrollIntoView({ block: "center" });
  if (window.hljs) $$("pre code").forEach((el) => window.hljs.highlightElement(el));

  // ---------- lesson page: quests ----------
  const box = $("#done");
  const day = box?.dataset.day;
  const article = $("article");
  if (day && article) {
    const h2s = $$("h2", article);
    const qas = $$("details.qa", article);
    const blocks = $$(".code", article);

    // quest panel
    const panel = document.createElement("div");
    panel.className = "quests";
    const goal = $("h1 + blockquote", article);
    goal ? goal.after(panel) : article.prepend(panel);
    const maxXP = h2s.length * 5 + qas.length * 20 + 100;
    function paintQuests() {
      const read = h2s.filter((h) => G.got[`read:${day}:${h.id}`]).length;
      const right = qas.filter((_, i) => G.got[`quiz:${day}:${i}`]).length;
      const tried = qas.filter((_, i) => G.got[`quiz:${day}:${i}`] || G.got[`try:${day}:${i}`]).length;
      const shipped = done.has(day);
      const earned = Object.entries(G.got).filter(([k]) => k.split(":")[1] === day && !k.startsWith("perfect")).reduce((s, [, v]) => s + v, 0);
      const row = (ok, icon, text, n, of, xp) =>
        `<li class="${ok ? "ok" : ""}"><span>${ok ? "✅" : icon}</span><span>${text}${of ? ` <small>${n}/${of}</small>` : ""}</span><em>+${xp} XP</em><i style="--p:${of ? (n / of) * 100 : ok ? 100 : 0}%"></i></li>`;
      panel.innerHTML = `<div class="qhead"><strong>🎯 Today's quests</strong><span>${Math.min(earned, maxXP)} / ${maxXP} XP</span></div><ul>
        ${row(read === h2s.length, "📖", "Read every section", read, h2s.length, h2s.length * 5)}
        ${qas.length ? row(tried === qas.length, "🧠", `<a href="#check-yourself">Beat the quiz</a>`, right, qas.length, qas.length * 20) : ""}
        ${row(shipped, "🚀", `<a href="#done">Ship it &amp; mark the day done</a>`, 0, 0, 100)}
      </ul>`;
    }
    document.addEventListener("game:paint", paintQuests);

    // reading: a section counts as read once you've spent a few seconds in it and reached the next section
    const seen = new Map();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const i = h2s.indexOf(e.target);
        if (i >= 0 && !seen.has(i)) seen.set(i, Date.now());
        const prev = i >= 0 ? i - 1 : h2s.length - 1; // the done box closes the last section
        if (prev >= 0 && seen.has(prev) && Date.now() - seen.get(prev) > 6000) award(`read:${day}:${h2s[prev].id}`, 5, "section read");
      }
    }, { rootMargin: "0px 0px -40% 0px" });
    h2s.forEach((h) => io.observe(h));
    io.observe(box.closest(".donebox") || box);

    // quiz: open the answer, then be honest
    qas.forEach((d, i) => {
      const act = document.createElement("div");
      act.className = "qa-act";
      d.after(act);
      const draw = () => {
        if (G.got[`quiz:${day}:${i}`]) act.innerHTML = `<span class="won">✅ Nailed it · +20 XP</span>`;
        else if (!d.open) act.innerHTML = `<span class="hint">🤔 Answer it in your head first, then open the answer.</span>`;
        else act.innerHTML = `<span>Did you get it?</span><button class="yes" type="button">✅ I got it</button><button class="no" type="button">🔁 Not yet</button>${G.got[`try:${day}:${i}`] ? `<small>Re-read the section above, then try again.</small>` : ""}`;
      };
      d.addEventListener("toggle", draw);
      act.addEventListener("click", (e) => {
        if (e.target.matches(".yes")) {
          if (award(`quiz:${day}:${i}`, 20, "correct answer")) { G.quizRight++; save(); sfx("good"); checkBadges(); }
          const allRight = qas.every((_, j) => G.got[`quiz:${day}:${j}`]);
          const noMiss = qas.every((_, j) => !G.got[`try:${day}:${j}`]);
          if (allRight && noMiss && award(`perfect:${day}`, 50, "⭐⭐⭐ perfect quiz")) boom(100);
          else if (allRight) toast("🧠 Quiz cleared!", "badge");
        }
        if (e.target.matches(".no")) { award(`try:${day}:${i}`, 5, "honest attempt"); sfx("bad"); d.open = false; }
        draw(); paint();
      });
      draw();
    });

    // finishing the day
    box.checked = done.has(day);
    box.addEventListener("change", () => {
      box.checked ? done.add(day) : done.delete(day);
      saveDone();
      if (box.checked) {
        if (!award(`ship:${day}`, 100, `Day ${day} complete`)) toast(`Day ${day} marked done`);
        boom(); sfx("level");
        const next = $(".pn a:last-child");
        if (next && next.textContent.includes("→")) toast(`Next mission: ${next.innerHTML}`, "badge");
      }
      checkBadges(); paint();
    });

    // copying code = doing, not just reading
    blocks.forEach((b, i) => b.dataset.i = i);
  }

  $$(".copy").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const text = btn.parentElement.querySelector("code").innerText;
      if (day && award(`copy:${day}:${btn.parentElement.dataset.i}`, 2, "code copied")) { G.copies++; save(); checkBadges(); }
      try { await navigator.clipboard.writeText(text); btn.textContent = "Copied!"; }
      catch { btn.textContent = "Select & copy"; }
      setTimeout(() => (btn.textContent = "Copy"), 1500);
    })
  );

  // ---------- home page dashboard ----------
  const dash = $("#dash");
  function paintDash() {
    if (!dash) return;
    const li = levelInfo();
    const next = Array.from({ length: 60 }, (_, i) => i + 1).find((n) => !done.has(String(n)));
    const s = streak();
    const got = BADGES.filter((b) => G.badges[b.id]).length;
    dash.innerHTML = `
      <section class="player">
        <div class="avatar">${li.avatar}</div>
        <div class="who">
          <input id="pname" value="${(G.name || "").replace(/"/g, "&quot;")}" placeholder="Type your name, player" aria-label="Your name" maxlength="30">
          <div class="rank">Level ${li.lv} · <b>${li.title}</b></div>
          <div class="lvbar"><i style="width:${li.pct}%"></i></div>
          <small>${li.into} / ${li.need} XP to level ${li.lv + 1}</small>
        </div>
        <div class="stats">
          <div><b>${G.xp}</b><span>XP</span></div>
          <div><b>${s}${s ? "🔥" : ""}</b><span>day streak</span></div>
          <div><b>${done.size}/60</b><span>days done</span></div>
          <div><b>${got}/${BADGES.length}</b><span>badges</span></div>
        </div>
        <div class="cta">
          ${next ? `<a class="btn primary" href="${P}days/day-${String(next).padStart(2, "0")}.html">▶ ${done.size ? "Continue" : "Start"}: Day ${next}</a>` : `<span class="btn primary">🎓 All 60 days done!</span>`}
          <a class="btn" href="${P}arcade.html">🎮 Play the Arcade</a>
        </div>
      </section>
      <section class="map">
        <h2 id="skill-map">🗺️ Skill map</h2>
        <p class="sub">Each tile is a day. Finish a whole row to clear the phase and earn its badge. ${s ? "" : "Do anything today to start a 🔥 streak."}</p>
        ${C.phases.map((ph, i) => `
          <div class="row p${i}${phaseDone(ph) ? " cleared" : ""}">
            <div class="pname">${ph.name}</div>
            <div class="tiles">${Array.from({ length: ph.b - ph.a + 1 }, (_, k) => {
              const n = ph.a + k, isDone = done.has(String(n));
              return `<a class="tile${isDone ? " done" : ""}${n === next ? " next" : ""}" href="${P}days/day-${String(n).padStart(2, "0")}.html" title="Day ${n}: ${(C.titles[n] || "").replace(/"/g, "&quot;")}">${isDone ? "★" : n}</a>`;
            }).join("")}</div>
          </div>`).join("")}
      </section>
      <section class="badges">
        <h2 id="badges">🏅 Badges</h2>
        <div class="bgrid">${BADGES.map((b) => `<div class="badge${G.badges[b.id] ? " on" : ""}" title="${b.how}"><span>${b.e}</span><b>${b.name}</b><small>${G.badges[b.id] ? "Unlocked " + G.badges[b.id] : b.how}</small></div>`).join("")}</div>
      </section>
      <details class="howxp"><summary>How do I earn XP?</summary>
        <ul><li>📖 Read a section of a lesson: <b>+5</b></li><li>🧠 Get a "Check yourself" question right: <b>+20</b> (honest "not yet": +5)</li>
        <li>⭐ Perfect quiz on the first try: <b>+50</b></li><li>📋 Copy a code block to try it: <b>+2</b></li><li>🚀 Finish a day: <b>+100</b></li>
        <li>🎮 Arcade: Daily Challenge <b>+50</b>, bosses <b>+150</b>, Quick Fire <b>+3</b> per right answer</li></ul>
        <p>Progress is saved in this browser only. <button type="button" id="reset" class="link">Reset my progress</button></p>
      </details>`;
    $("#pname").addEventListener("change", (e) => { G.name = e.target.value.trim(); save(); });
    $("#reset").addEventListener("click", () => {
      if (confirm("Delete all your XP, badges and finished days in this browser?")) { localStorage.removeItem(GAME_KEY); localStorage.removeItem(DONE_KEY); location.reload(); }
    });
  }
  document.addEventListener("game:paint", paintDash);

  // shared API for the arcade
  window.GAME = { G, save, gain, award, toast, boom, sfx, done, BADGES, levelInfo, streak, checkBadges, paint, dayStr };

  checkBadges();
  paint();
})();
