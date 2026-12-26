// Quartz owns URL changes, history, anchor resolution and restoration. These
// hooks run only after its fetch succeeds and never delay the DOM replacement.
export function installNavigationMotion() {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;
  let moveFocus = false;
  let changing = false;
  let throughHistory = false;
  let arrival: Animation | undefined;
  let finish = 0;
  const settle = () => {
    clearTimeout(finish);
    arrival?.cancel();
    arrival = undefined;
    delete root.dataset.arriving;
  };
  // Same-document history entries (headings, for example) don't trigger nav.
  // Only treat the new page as a return if its URL already changed at prenav.
  document.addEventListener("prenav", () => {
    settle();
    changing = true;
    throughHistory = document.body?.dataset.root !== undefined &&
      location.pathname !== document.body.dataset.root + document.body.dataset.route?.slice(1);
    moveFocus = Boolean(document.activeElement?.matches(":focus-visible"));
    root.dataset.navigating = "";
  });
  document.addEventListener("nav", () => {
    if (!changing) return;
    changing = false;
    delete root.dataset.navigating;
    const main = document.getElementById("main-content");
    if (!main) return;
    if (moveFocus && !document.querySelector("dialog[open]")) main.focus({ preventScroll: true });
    if (reduced.matches || !main.animate || document.hidden) return;
    root.dataset.arriving = "";
    finish = window.setTimeout(settle, 300);
    arrival = main.animate([
      { opacity: .58, transform: throughHistory ? "translateY(-4px)" : "translateY(5px)" },
      { opacity: 1, transform: "none" },
    ], { duration: throughHistory ? 180 : 210, easing: "cubic-bezier(.2,.75,.25,1)" });
  });
  reduced.addEventListener("change", () => { if (reduced.matches) settle(); });
  window.addEventListener("pagehide", settle);
}
