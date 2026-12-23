/**
 * Component: menus at their buttons on the web (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * A browser opens a popover in the middle of the window; a Mac opens it at the button. scripts/build-web.mjs puts this in every page.
 */
(() => {
  let at = null; // where the last press was: the button for a click, the pointer for a right click
  const noted = (e) => {
    const button = e.type === 'contextmenu' ? null : e.target.closest?.('button, a, [role="button"]');
    const box = button?.getBoundingClientRect();
    at = { left: box?.left ?? e.clientX, right: box?.right ?? e.clientX, top: box?.top ?? e.clientY, bottom: box?.bottom ?? e.clientY, when: Date.now() };
  };
  addEventListener('click', noted, true);
  addEventListener('contextmenu', noted, true);
  const place = (pop) => {
    if (!at || Date.now() - at.when > 1000) return;
    const { offsetWidth: w, offsetHeight: h } = pop;
    const left = at.left + w + 8 <= innerWidth ? at.left : at.right - w;
    const below = at.bottom + 4;
    const top = below + h + 8 <= innerHeight ? below : at.top - h - 4;
    Object.assign(pop.style, {
      position: 'fixed', margin: '0', right: 'auto', bottom: 'auto',
      left: `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`,
      top: `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`,
      maxHeight: 'calc(100vh - 16px)', overflowY: 'auto',
    });
  };
  // Its content can still be on its way when it opens, so it is placed again as it grows.
  const growing = new ResizeObserver((all) => all.forEach(({ target }) => place(target)));
  document.addEventListener('toggle', (e) => {
    if (!e.target.matches?.('[popover]')) return;
    if (e.newState === 'open') {
      place(e.target);
      growing.observe(e.target);
      setTimeout(() => growing.unobserve(e.target), 900);
    } else growing.unobserve(e.target);
  }, true);
})();
