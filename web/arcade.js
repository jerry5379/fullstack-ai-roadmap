// Arcade: three games built from the lessons' "Check yourself" questions.
//  📅 Daily Challenge: 5 questions picked by today's date, +50 XP once a day (keeps your streak alive)
//  ⚡ Quick Fire: endless, 3 lives, 15 s per question, combo multiplier, high score
//  🐉 Boss Battles: one boss per phase, 8 hits to win, 3 hearts
(async () => {
  const GM = window.GAME, C = window.COURSE;
  const root = document.getElementById("arcade");
  if (!GM || !root) return;
  const { G, save, gain, award, toast, boom, sfx, done, dayStr } = GM;

  let BANK = [];
  try { BANK = await (await fetch("assets/quiz.json")).json(); }
  catch { root.innerHTML = "<p>Could not load the questions. Check your connection and refresh.</p>"; return; }

  const BOSSES = [
    { e: "👺", name: "The 404 Goblin", line: "Your links are broken and your CSS is a lie!" },
    { e: "🐍", name: "The Indentation Serpent", line: "One wrong space and you're mine." },
    { e: "🐲", name: "The Re-render Hydra", line: "Cut one state, two re-renders grow back!" },
    { e: "🗿", name: "The Deadlock Golem", line: "Your transactions wait forever…" },
    { e: "🐙", name: "The Kubernetes Kraken", line: "CrashLoopBackOff for all eternity!" },
    { e: "👻", name: "The Hallucination Wraith", line: "I'm 100% confident and 100% wrong." },
    { e: "🌩️", name: "The Thundering Herd", line: "A million requests. One cache miss." },
    { e: "🦖", name: "The Final Deploy", line: "Friday, 5:59 PM. Push to prod. I dare you." },
  ];

  // ---------- helpers ----------
  const rnd = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); // tiny seeded RNG
  const shuffle = (a, r = Math.random) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const strip = (h) => h.replace(/<[^>]+>/g, "");
  function options(q, r = Math.random) {
    const same = BANK.filter((x) => x !== q && x.p === q.p && strip(x.a) !== strip(q.a));
    const pool = same.length >= 3 ? same : BANK.filter((x) => x !== q);
    return shuffle([q.a, ...shuffle(pool, r).slice(0, 3).map((x) => x.a)], r);
  }
  const hearts = (n, max = 3) => "❤️".repeat(n) + "🖤".repeat(Math.max(0, max - n));
  const dayLink = (d) => `<a href="days/day-${String(d).padStart(2, "0")}.html#check-yourself" target="_blank">Day ${d}</a>`;

  // ---------- menu ----------
  function menu() {
    const today = dayStr();
    const dailyDone = G.got[`daily:${today}`];
    const scope = done.size ? `Questions come from the <b>${done.size}</b> day${done.size > 1 ? "s" : ""} you've finished.` : "You haven't finished a day yet, so questions come from the whole course.";
    root.innerHTML = `
      <div class="games">
        <button class="game g-daily" data-g="daily" ${dailyDone ? "disabled" : ""}>
          <span class="ge">📅</span><b>Daily Challenge</b><small>${dailyDone ? "✅ Done today, come back tomorrow" : "5 questions · +50 XP · keeps your 🔥 streak"}</small></button>
        <button class="game g-quick" data-g="quick">
          <span class="ge">⚡</span><b>Quick Fire</b><small>3 lives · 15 s each · combos · best: ${G.arcadeBest || 0}</small></button>
      </div>
      <p class="sub">${scope}</p>
      <h2 id="bosses">🐉 Boss Battles</h2>
      <p class="sub">Each boss guards one phase. Land 8 hits before you lose 3 hearts. First win: <b>+150 XP</b>.</p>
      <div class="bossgrid">${C.phases.map((ph, i) => {
        const beat = G.bosses[i];
        const ready = Array.from({ length: ph.b - ph.a + 1 }, (_, k) => done.has(String(ph.a + k))).every(Boolean);
        return `<button class="boss${beat ? " beat" : ""}" data-g="boss" data-p="${i}">
          <span class="ge">${beat ? "💀" : BOSSES[i].e}</span><b>${BOSSES[i].name}</b>
          <small>${ph.name} · Days ${ph.a}–${ph.b}</small>
          <small>${beat ? "✅ Defeated" : ready ? "⚔️ You're ready!" : "Tip: finish the phase first"}</small></button>`;
      }).join("")}</div>
      <p class="sub"><label><input type="checkbox" id="snd" ${G.sound ? "checked" : ""}> 🔊 Sound effects</label></p>`;
    root.querySelector("#snd").addEventListener("change", (e) => { G.sound = e.target.checked; save(); });
    root.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => {
      const g = b.dataset.g;
      if (g === "daily") daily();
      if (g === "quick") quick();
      if (g === "boss") boss(Number(b.dataset.p));
      root.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
  }

  // ---------- one question on screen ----------
  // returns a promise of { right, timedOut, ms }
  function ask(q, { hud, seconds = 0, r } = {}) {
    return new Promise((resolve) => {
      const opts = options(q, r);
      const started = Date.now();
      root.innerHTML = `
        <div class="play">
          <div class="hud">${hud}</div>
          ${seconds ? `<div class="timer"><i></i></div>` : ""}
          <div class="q"><small>${dayLink(q.d)} · ${C.titles[q.d] || ""}</small><p>${q.q}</p></div>
          <div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}"><kbd>${i + 1}</kbd><span>${o}</span></button>`).join("")}</div>
          <div class="after"></div>
          <button class="quit link" type="button">✖ Quit to Arcade</button>
        </div>`;
      const bar = root.querySelector(".timer i");
      let over = false, timer;
      if (seconds) {
        bar.style.transition = `width ${seconds}s linear`;
        requestAnimationFrame(() => requestAnimationFrame(() => (bar.style.width = "0%")));
        timer = setTimeout(() => pick(-1), seconds * 1000);
      }
      function pick(i) {
        if (over) return; over = true; clearTimeout(timer); document.removeEventListener("keydown", key);
        if (bar) { bar.style.transition = "none"; bar.style.width = getComputedStyle(bar).width; }
        const right = i >= 0 && opts[i] === q.a;
        root.querySelectorAll(".opt").forEach((b, k) => {
          b.disabled = true;
          if (opts[k] === q.a) b.classList.add("right");
          else if (k === i) b.classList.add("wrong");
        });
        sfx(right ? "good" : "bad");
        const after = root.querySelector(".after");
        const res = { right, timedOut: i < 0, ms: Date.now() - started };
        if (right) { after.innerHTML = `<p class="good">✅ Correct!</p>`; setTimeout(() => resolve(res), 900); }
        else {
          after.innerHTML = `<p class="bad">${i < 0 ? "⏰ Time's up!" : "❌ Not quite."} The right answer is highlighted. Revise it in ${dayLink(q.d)}.</p><button class="btn primary next" type="button">Next ▶</button>`;
          after.querySelector(".next").focus();
          after.querySelector(".next").addEventListener("click", () => resolve(res));
        }
      }
      function key(e) { const n = Number(e.key); if (n >= 1 && n <= opts.length) pick(n - 1); }
      document.addEventListener("keydown", key);
      root.querySelectorAll(".opt").forEach((b) => b.addEventListener("click", () => pick(Number(b.dataset.i))));
      root.querySelector(".quit").addEventListener("click", () => { over = true; clearTimeout(timer); document.removeEventListener("keydown", key); resolve(null); });
    });
  }

  const myPool = () => { const p = BANK.filter((q) => done.has(String(q.d))); return p.length >= 8 ? p : BANK; };

  function endScreen(html) {
    root.innerHTML = `<div class="play end">${html}<div class="cta"><button class="btn primary again" type="button">↻ Play again</button><button class="btn back" type="button">🎮 Arcade menu</button></div></div>`;
    root.querySelector(".back").addEventListener("click", menu);
    return root.querySelector(".again");
  }

  // ---------- 📅 Daily Challenge ----------
  async function daily() {
    const today = dayStr();
    const r = rnd(Number(today.replace(/-/g, "")));
    const qs = shuffle(myPool(), r).slice(0, 5);
    let score = 0;
    for (let i = 0; i < qs.length; i++) {
      const res = await ask(qs[i], { hud: `<span>📅 Daily Challenge</span><span>Question ${i + 1}/5</span><span>✅ ${score}</span>`, r });
      if (!res) return menu();
      if (res.right) score++;
    }
    const first = award(`daily:${today}`, 50, "Daily Challenge");
    if (score === 5) boom();
    endScreen(`<h2>${score === 5 ? "🌟 Perfect day!" : score >= 3 ? "💪 Nice work!" : "📚 Good practice!"}</h2>
      <p class="big">${score} / 5</p><p>${first ? "+50 XP earned. Your 🔥 streak is safe for today." : "Already claimed today."} New challenge tomorrow.</p>`)
      .remove(); // one daily challenge per day
  }

  // ---------- ⚡ Quick Fire ----------
  async function quick() {
    let lives = 3, score = 0, combo = 0, right = 0, n = 0;
    const deck = shuffle(myPool());
    while (lives > 0) {
      const q = deck[n++ % deck.length];
      const mult = Math.min(5, 1 + Math.floor(combo / 3));
      const res = await ask(q, { hud: `<span>${hearts(lives)}</span><span>⚡ ${score}</span><span class="combo${mult > 1 ? " hot" : ""}">x${mult}</span>`, seconds: 15 });
      if (!res) return menu();
      if (res.right) {
        right++; combo++;
        score += mult * (100 + Math.max(0, Math.round((15000 - res.ms) / 150)));
      } else { lives--; combo = 0; }
    }
    const best = score > (G.arcadeBest || 0);
    if (best) { G.arcadeBest = score; save(); }
    if (right) gain(right * 3, `Quick Fire: ${right} right`);
    if (best && score > 0) boom();
    endScreen(`<h2>${best ? "🏆 New high score!" : "💥 Game over"}</h2><p class="big">${score}</p>
      <p>${right} correct · best ${G.arcadeBest}</p>`).addEventListener("click", quick);
  }

  // ---------- 🐉 Boss Battle ----------
  async function boss(p) {
    const B = BOSSES[p], ph = C.phases[p];
    let hp = 8, lives = 3, n = 0;
    const deck = shuffle(BANK.filter((q) => q.p === p));
    root.innerHTML = `<div class="play end"><div class="bossbig">${B.e}</div><h2>${B.name}</h2><p><i>"${B.line}"</i></p><p>${ph.name} · Days ${ph.a}–${ph.b}</p><div class="cta"><button class="btn primary fight" type="button">⚔️ Fight!</button><button class="btn back" type="button">Run away</button></div></div>`;
    root.querySelector(".back").addEventListener("click", menu);
    await new Promise((res) => root.querySelector(".fight").addEventListener("click", res));
    while (hp > 0 && lives > 0) {
      const q = deck[n++ % deck.length];
      const res = await ask(q, {
        hud: `<span>${hearts(lives)}</span><span class="bosshp"><b>${B.e} ${B.name}</b><span class="hpbar"><i style="width:${(hp / 8) * 100}%"></i></span></span>`,
        seconds: 20,
      });
      if (!res) return menu();
      if (res.right) { hp--; sfx("hit"); } else lives--;
    }
    const won = hp === 0;
    if (won) {
      const first = !G.bosses[p];
      G.bosses[p] = dayStr(); save();
      if (first) gain(150, `${B.name} defeated`); else gain(10, "boss rematch");
      GM.checkBadges(); boom(200); sfx("level");
    }
    endScreen(won
      ? `<div class="bossbig">💀</div><h2>Victory!</h2><p>You defeated <b>${B.name}</b>.</p>`
      : `<div class="bossbig">${B.e}</div><h2>Defeated…</h2><p>${B.name} still has ${hp} HP left. Revise Days ${ph.a}–${ph.b} and come back stronger.</p>`
    ).addEventListener("click", () => boss(p));
  }

  menu();
})();
