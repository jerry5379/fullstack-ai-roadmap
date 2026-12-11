// Progress tracking (saved in this browser), mobile menu, copy buttons, syntax highlighting
(() => {
  const KEY = "roadmap60-done";
  const done = new Set(JSON.parse(localStorage.getItem(KEY) || "[]").map(String));

  function paint() {
    document.querySelectorAll("[data-nav-day]").forEach((a) => a.classList.toggle("done", done.has(a.dataset.navDay)));
    const pct = document.getElementById("pct");
    if (pct) pct.textContent = `${done.size}/60`;
    const fill = document.getElementById("fill");
    if (fill) fill.style.width = `${(done.size / 60) * 100}%`;
  }

  const box = document.getElementById("done");
  if (box) {
    box.checked = done.has(box.dataset.day);
    box.addEventListener("change", () => {
      box.checked ? done.add(box.dataset.day) : done.delete(box.dataset.day);
      localStorage.setItem(KEY, JSON.stringify([...done]));
      paint();
    });
  }

  const nav = document.getElementById("nav");
  document.getElementById("menu")?.addEventListener("click", () => nav.classList.toggle("open"));
  nav?.addEventListener("click", (e) => { if (e.target.closest("a")) nav.classList.remove("open"); });
  nav?.querySelector(".cur")?.scrollIntoView({ block: "center" });

  document.querySelectorAll(".copy").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const text = btn.parentElement.querySelector("code").innerText;
      try { await navigator.clipboard.writeText(text); btn.textContent = "Copied!"; }
      catch { btn.textContent = "Select & copy"; }
      setTimeout(() => (btn.textContent = "Copy"), 1500);
    })
  );

  if (window.hljs) document.querySelectorAll("pre code").forEach((el) => window.hljs.highlightElement(el));
  paint();
})();
