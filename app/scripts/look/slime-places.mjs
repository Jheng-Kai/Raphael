export function slimePlaces() {
  const where = node => node.closest(".mb-list .mb-row, .mb-list .mb-tile") ? "list" : node.closest(".live-presence") ? "line" : "elsewhere";
  const name = node => `${node.tagName.toLowerCase()}${node.className && typeof node.className === "string" ? `.${node.className.trim().split(/\s+/).join(".")}` : ""}`;
  const here = surface => {
    const host = surface.closest(".av, .mb-row, .mb-tile, .live-presence, .room-avatar, .ra-face, .mb-det, .mb-head, .ms-pane, .card, .modal-scrim, .ob-floaters, .menu, .store-entry") ?? surface.parentElement;
    return host ? name(host) : "page";
  };
  const found = { list: 0, line: 0, elsewhere: 0 }, offenders = [];
  for (const animation of document.getAnimations?.() ?? []) {
    if (animation.playState !== "running") continue;
    const target = animation.effect?.target;
    const surface = target instanceof Element ? target.closest(".slime-surface") : null;
    if (!surface) continue;
    const place = where(surface);
    found[place]++;
    if (place === "elsewhere") offenders.push({ at: here(surface), reason: `${animation.constructor?.name ?? "animation"} ${animation.animationName ?? animation.transitionProperty ?? ""}`.trim() });
  }
  const surfaces = [...document.querySelectorAll(".slime-surface")];
  for (const surface of surfaces) {
    if (where(surface) !== "elsewhere") continue;
    if (!surface.hasAttribute("data-slime-still")) offenders.push({ at: here(surface), reason: "is not drawn as a picture" });
    if (surface.querySelector(".slime-loop")) offenders.push({ at: here(surface), reason: "carries animation strips" });
    for (const node of [surface, ...surface.querySelectorAll("*")]) {
      const style = getComputedStyle(node);
      if (style.animationName && style.animationName !== "none") { offenders.push({ at: here(surface), reason: `${name(node)} has animation-name ${style.animationName}` }); break; }
      if (style.transitionDuration && !/^(?:0s,?\s*)+$/.test(style.transitionDuration)) { offenders.push({ at: here(surface), reason: `${name(node)} has a transition (${style.transitionDuration})` }); break; }
    }
  }
  const listShown = [...document.querySelectorAll(".mb-list .mb-row, .mb-list .mb-tile")].some(row => {
    const rect = row.getBoundingClientRect();
    return getComputedStyle(row).visibility !== "hidden" && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
  });
  return { surfaces: surfaces.length, found, listShown, offenders: offenders.slice(0, 20) };
}

export function placesProblems(result, expect = {}) {
  const problems = result.offenders.map(offender => `a slime moves or could move at ${offender.at}: ${offender.reason}`);
  if (expect.list && result.listShown !== false && result.found.list === 0) problems.push("no slime moves in the member list while a member works");
  if (expect.line && result.found.line === 0) problems.push("no slime moves in the thinking line while a member works");
  if (expect.picturesOnly && (result.found.list || result.found.line)) problems.push("a slime moves where only pictures were expected");
  return problems;
}
