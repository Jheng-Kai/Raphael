export function auditDocument(doc = document, viewport = { width: innerWidth, height: innerHeight }, namespaces = [], latinAllowed = null, englishUI = [], overflowOrphans = []) {
  const win = doc.defaultView;
  const describe = element => ({ tag: element.tagName.toLowerCase(), id: element.id, class: typeof element.className === "string" ? element.className : "", text: element.textContent?.trim().slice(0, 100), ...(element.getAttribute?.("aria-label") ? { label: element.getAttribute("aria-label") } : {}) });
  const visible = element => {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent);
      if (parent.hidden || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
    }
    return true;
  };
  const root = doc.scrollingElement ?? doc.documentElement;
  const bodyStyle = win.getComputedStyle(doc.body);
  const pageScrolls = !/hidden|clip/.test(bodyStyle.overflowY || bodyStyle.overflow) && root.scrollHeight > root.clientHeight + 1;
  const clipped = element => {
    const box = element.getBoundingClientRect();
    for (let parent = element.parentElement; parent && parent !== doc.body; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), rect = parent.getBoundingClientRect();
      const x = /auto|scroll|hidden|clip/.test(style.overflowX || style.overflow);
      const y = /auto|scroll|hidden|clip/.test(style.overflowY || style.overflow);
      if ((x && (box.left < rect.left - 1 || box.right > rect.right + 1)) || (y && (box.top < rect.top - 1 || box.bottom > rect.bottom + 1))) return true;
    }
    return pageScrolls && (box.top < -1 || box.bottom > viewport.height + 1);
  };
  const onScreen = element => {
    const box = element.getBoundingClientRect();
    let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(viewport.width, box.right), bottom = Math.min(viewport.height, box.bottom);
    for (let parent = element.parentElement; parent && parent !== doc.body; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), rect = parent.getBoundingClientRect();
      if (/auto|scroll|hidden|clip/.test(style.overflowX || style.overflow)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (/auto|scroll|hidden|clip/.test(style.overflowY || style.overflow)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    }
    return right > left && bottom > top;
  };
  const shownRect = element => {
    const box = element.getBoundingClientRect();
    let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(viewport.width, box.right), bottom = Math.min(viewport.height, box.bottom);
    for (let parent = element.parentElement; parent && parent !== doc.body; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), rect = parent.getBoundingClientRect();
      if (/auto|scroll|hidden|clip/.test(style.overflowX || style.overflow)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (/auto|scroll|hidden|clip/.test(style.overflowY || style.overflow)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    }
    return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
  };
  const PRESSABLE = 'button, a[href], input:not([type="hidden"]), textarea, select, summary, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]';
  const NEVER_COVERED_EXEMPT = '.window-resize';
  const fixedLayer = node => {
    for (let n = node; n && n !== doc.body; n = n.parentElement) {
      const style = win.getComputedStyle(n);
      if (style.position === 'fixed' || (style.position === 'absolute' && /^[1-9]\d*$/.test(style.zIndex)) || /(?:^|[\s-])scrim(?:$|[\s-])/.test(typeof n.className === 'string' ? n.className : '')) return n;
    }
    return null;
  };
  const coverOf = (element, x, y) => {
    const top = doc.elementFromPoint?.(x, y);
    if (!top || top === element || element.contains(top) || top.contains(element)) return null;
    if ([...(element.labels ?? [])].some(label => label === top || label.contains(top))) return null;
    const row = top.closest?.('[data-window-drag]');
    if (row && !row.contains(element)) return null;
    const foot = top.closest?.('.ra-stage.is-page > .ra-dock');
    if (foot && !foot.contains(element)) return null;
    const head = top.closest?.('.modal > :is(.modal-bar, .modal-x), .modal-body :is(.page-bar, .cs-bar, .cs-composio-setup)');
    if (head && !head.contains(element)) return null;
    const layer = fixedLayer(top);
    return layer && !layer.contains(element) ? null : top;
  };
  const destroyWords = /^(?:確定)?(?:全部)?(?:清除|刪除|移除)|^(?:clear|delete|remove)\b|消去|削除/i;
  const soleDelete = '.wrow button.danger[data-act="word-delete"], .hrow button.danger[data-act="history-delete"], .lm-row > button.danger[data-act="local-delete"], .msg-person button.danger[data-msg="user-remove"]';
  const destroyMayStand = '[role="menu"], .menu, .cs-dialog, .mb-dialog, .vault-page, .skl-page, .ms-subhead, .svc-page .svc-card > .row > .ctl > .svc-remove, .modal-scrim:not([data-standalone]) .rules-row, .composer, .cmp-fmt, .draft-panel, .mp-star';
  const destroysInTheOpen = button => {
    if (button.matches(soleDelete)) return false;
    const name = (button.getAttribute('aria-label') || button.textContent).trim();
    const dataHeading = button.matches('.modal-body .data-section > .data-heading > button[data-act="data-clear"]:is([data-what="dictation"], [data-what="conversation"])');
    return name.length <= 24 && destroyWords.test(name) && !button.closest(destroyMayStand) && !dataHeading;
  };
  const IANA_ZONE_ID = /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?/g;
  const outsideViewport = [], horizontalOverflow = [], missingI18nKeys = [], nativeControls = [], invalidDurations = [], mixedLanguage = [], rawMarkdown = [], productRules = [], clippedText = [];
  const markdownPattern = /(?:^|\r?\n)[\t ]*(?:#{1,6}(?:[\t ]|$)|-\s+\[[ xX]\])|\*\*[^*\r\n]+\*\*|`{3,}/;
  const checkMarkdown = element => {
    if (element.closest("textarea, .message-code pre, .checkpoint pre code, .diagram-view")) return;
    for (const node of element.childNodes) if (node.nodeType === 3 && markdownPattern.test(node.textContent))
      rawMarkdown.push({ ...describe(element), text: node.textContent.trim().slice(0, 200) });
  };
  if (visible(doc.body) && onScreen(doc.body)) checkMarkdown(doc.body);
  const allowed = latinAllowed && new Set(latinAllowed), seenWords = new Set();
  const phrases = latinAllowed?.filter(name => /\s|=|\d/.test(name)) ?? [];
  const productPattern = phrases.length ? new RegExp(`\\b(?:${phrases.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi") : null;
  const keyPattern = /\b([a-z][A-Za-z0-9]*\.[A-Za-z0-9_.-]+)\b/g;
  const seenKeys = new Set();
  const reachIntoPadding = element => {
    const area = element.closest(".modal-body");
    if (!area) return 0;
    const reach = Math.max(0, ...[...element.querySelectorAll(".page-bar, .cs-card, .cs-linked, .skl-row")].map(part => -parseFloat(win.getComputedStyle(part).marginRight) || 0));
    return reach <= (parseFloat(win.getComputedStyle(area).paddingRight) || 0) + 1 ? reach : 0;
  };
  const tips = [...doc.querySelectorAll('[role="tooltip"], .rc-tip')].filter(visible);
  const notices = [...doc.querySelectorAll(".toast")].filter(visible);
  for (const extra of notices.slice(1)) productRules.push({ ...describe(extra), rule: "R-TOAST-01", reason: "More than one notice is visible" });
  if (notices.length && tips.length) productRules.push({ ...describe(tips[0]), rule: "R-TOAST-01", reason: "A tip covers a notice" });
  const popover = doc.querySelector("#app-popover");
  const owners = [...doc.querySelectorAll("#app-popover [aria-describedby], #app-submenu [aria-describedby]")].filter(visible);
  const owned = tips.find(tip => tip.id && owners.some(control => control.getAttribute("aria-describedby").split(/\s+/).includes(tip.id)));
  const extras = popover && visible(popover) ? tips.filter(tip => tip !== owned) : tips.slice(1);
  for (const extra of extras) productRules.push({ ...describe(extra), rule: "R-UI-26", reason: "A second tip or card is open beside another tip or menu" });
  for (const element of doc.body.querySelectorAll("*")) {
    if (!visible(element)) continue;
    const box = element.getBoundingClientRect(), style = win.getComputedStyle(element);
    const description = describe(element);
    if (!element.matches(".window-resize") && !clipped(element) && (box.left < -1 || box.top < -1 || box.right > viewport.width + 1 || box.bottom > viewport.height + 1))
      outsideViewport.push({ ...description, bounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } });
    if (element.namespaceURI !== 'http://www.w3.org/2000/svg' && !element.closest?.('.katex-mathml') && element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1 && !/auto|scroll|hidden|clip/.test(style.overflowX || style.overflow) && element.scrollWidth > element.clientWidth + 1 + reachIntoPadding(element))
      horizontalOverflow.push({ ...description, width: element.clientWidth, scrollWidth: element.scrollWidth });
    if (!onScreen(element)) continue;
    if (element.namespaceURI !== 'http://www.w3.org/2000/svg' && box.width > 2 && box.height > 2 && [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim())) {
      const cutX = /hidden|clip/.test(style.overflowX) && style.textOverflow !== 'ellipsis' && element.scrollWidth > element.clientWidth + 1;
      const cutY = /hidden|clip/.test(style.overflowY) && !(parseInt(style.webkitLineClamp, 10) > 0) && element.scrollHeight > element.clientHeight + 1;
      if (cutX || cutY) clippedText.push({ ...description, cut: cutX ? `x ${element.scrollWidth}>${element.clientWidth}` : `y ${element.scrollHeight}>${element.clientHeight}` });
    }
    if (element.matches(PRESSABLE) && box.width >= 6 && box.height >= 6 && !element.closest(NEVER_COVERED_EXEMPT)) {
      const rect = shownRect(element);
      if (rect && rect.width >= 6 && rect.height >= 6) {
        const at = [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]].map(([x, y]) => [rect.left + rect.width * x, rect.top + rect.height * y]);
        const covers = at.map(([x, y]) => coverOf(element, x, y)).filter(Boolean);
        const centre = coverOf(element, at[0][0], at[0][1]);
        if (centre || covers.length >= 3) productRules.push({ ...description, rule: 'R-UI-145', reason: `A control is covered by ${(() => { const o = describe(centre || covers[0]); return `<${o.tag}${o.class ? ' class="' + o.class + '"' : ''}> "${(o.text || '').slice(0, 40)}"`; })()}` });
      }
    }
    const floatingLatest = element.matches(".page-agent .ra-stage > button.conversation-latest, .peer-chat > button.conversation-latest");
    const sidebarAction = element.matches(".peer-head > .btn.icon.subagent-nav, .side .btn.icon, .page-agent .mb-det-head .btn.icon, .page-agent .mb-head :is(.ra-tools, .mb-head-l, .room-picker) .btn.icon, :is(.mb-dlg-head, .cs-dlg-head, .room-side-thread > header, .desktop-panel[data-expanded] .desktop-dock) .btn.icon, .btn.icon.close-button, .ob-foot .ob-pair > .btn.icon, .ms-cover > .btn.icon.ms-cover-btn, .ms-bar > .btn.icon.ms-back");
    const violation = (rule, reason) => productRules.push({ ...description, rule, reason });
    if (floatingLatest && !element.matches(".peer-latest")) {
      const count = element.dataset.news;
      const pill = /^(?:[1-9][0-9]?|99[+])$/.test(count) && element.textContent.includes(count);
      const width = pill ? box.width > 32 && box.width <= element.parentElement.getBoundingClientRect().width + 1 : count === undefined && Math.abs(box.width - 32) <= 1;
      if (!width || Math.abs(box.height - 32) > 1) violation("R-UI-105", "Only a count widens the 32 px latest button");
    }
    if (element.matches('button') && !/auto|scroll|hidden|clip/.test(style.overflowY) && element.parentElement && /auto|scroll/.test(win.getComputedStyle(element.parentElement).overflowY)) {
      const parts = [...element.children].filter(child => visible(child) && !['absolute', 'fixed'].includes(win.getComputedStyle(child).position)).map(child => child.getBoundingClientRect());
      const spill = Math.max(0, ...parts.map(part => Math.max(box.top - part.top, part.bottom - box.bottom)));
      if (spill > 1) violation('R-UI-181', `A row of a scrolling list is shorter than what it holds: its content runs ${Math.round(spill)}px past its edge`);
    }
    if (element.matches('button:disabled[title], [aria-disabled="true"][title]')) {
      const title = element.getAttribute('title')?.trim();
      const label = element.getAttribute('aria-label')?.trim() || element.textContent.trim();
      const context = element.parentElement;
      const visibleText = node => node.nodeType === 3 ? node.textContent : node.nodeType === 1 && visible(node) && onScreen(node) ? [...node.childNodes].map(visibleText).join('') : '';
      const text = context ? visibleText(context).trim() : '';
      if (title && title !== label && !text.includes(title)) violation('R-UI-69', 'A disabled control explains its reason only in a hover title');
    }
    if (element.matches('.page-agent .ans.thinking')) violation('R-UI-38', 'Conversation waiting must use the shared work line');
    if (element.matches('.chat-message') && box.width > 0) {
      const spans = [...element.children].map(child => {
        const rect = child.getBoundingClientRect(), own = win.getComputedStyle(child);
        return rect.width ? [rect.left - (parseFloat(own.marginLeft) || 0), rect.right + (parseFloat(own.marginRight) || 0)] : null;
      }).filter(Boolean);
      const resting = element.querySelector(':scope > .message-actions')?.getBoundingClientRect().width === 0 ? parseFloat(style.columnGap) || 0 : 0;
      const allowed = (spans.length ? Math.max(...spans.map(span => span[1])) - Math.min(...spans.map(span => span[0])) : 0) + resting;
      const parts = [...element.children].map(child => `${child.className.split(' ')[0] || child.tagName}:${Math.round(child.getBoundingClientRect().left - box.left)}+${Math.round(child.getBoundingClientRect().width)}`).join(' ');
      if (box.width > allowed + 2) violation('R-UI-104', `A message is wider than its bubble and actions: ${Math.round(box.width)} > ${Math.round(allowed)} (${parts})`);
    }
    const scrollbar = element.offsetWidth - element.clientWidth - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0);
    if (['auto', 'scroll'].includes(style.overflowY) && scrollbar > 1 && !element.matches('.main, .modal-body, [data-pane-scroll]')) violation('R-UI-62', 'A scrollbar takes room from a narrow part; only a wide page shows one');
    if (element.matches('.main') && scrollbar > 1 && element.querySelector(':scope > .page-agent:not([hidden])')) violation('R-UI-62', 'A conversation never scrolls the main area, so it keeps no strip for a scrollbar');
    else if (element.matches('.main') && element.scrollHeight > element.clientHeight + 1 && element.querySelector(':scope > .page-agent:not([hidden])')) violation('R-UI-62', `A conversation scrolls inside itself, yet the main area around it scrolls ${element.scrollHeight - element.clientHeight}px`);
    if (element.matches('.mb-av-slime') && style.overflow !== 'visible') {
      const reserve = Number(style.overflowClipMargin?.match(/([\d.]+)px/)?.[1] ?? 0);
      if (style.overflow !== 'clip' || reserve < Math.max(box.width, box.height)) violation('R-UI-54', 'A crop cuts the horns and wings of a slime');
    }
    if (element.matches('.mb-av-slime') && (box.width % 1 || box.height % 1)) violation('R-UI-63', `A slime on a fraction of a pixel is drawn soft: ${box.width} x ${box.height}`);
    if (element.matches('.shimmer')) {
      const mask=element.querySelector(':scope > .shimmer-mask'), copy=mask?.querySelector(':scope > .shimmer-band > .shimmer-copy'), fill=node => win.getComputedStyle(node).getPropertyValue('-webkit-text-fill-color');
      const hidden=mask && win.getComputedStyle(mask).display === 'none', still=win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (!mask || (hidden ? !still : !copy || win.getComputedStyle(copy.parentElement).maskImage === 'none' || fill(copy) === fill(element))) violation('R-UI-55', 'A light passing over words in the colour of the words shows nothing');
    }
    if (element.matches('button.btn.icon')) {
      if (!floatingLatest && !sidebarAction && !element.matches('.btn.back-button[data-nav-back]') && !['transparent', 'rgba(0, 0, 0, 0)', ''].includes(style.backgroundColor)) violation('R-UI-16', 'Icon action has a background surface');
      const glyph = element.querySelector(':scope > svg.i');
      if (glyph) {
        const rect = glyph.getBoundingClientRect();
        const sizes = element.matches('.cmp-send') ? [32] : [16, 18, 20];
        let zoom = 1;
        for (let parent = element; parent; parent = parent.parentElement) {
          const parentStyle = win.getComputedStyle(parent);
          zoom *= parseFloat(parentStyle.zoom) || 1;
        }
        if (!sizes.some(size => Math.abs(rect.width / zoom - size) <= .5 && Math.abs(rect.height / zoom - size) <= .5)) violation('R-UI-19', 'Action glyph does not use the shared icon sizes');
        if (Math.abs(rect.left + rect.width / 2 - box.left - box.width / 2) > 1 || Math.abs(rect.top + rect.height / 2 - box.top - box.height / 2) > 1) violation('R-UI-19', 'Action glyph is not centered');
      }
    }
    if (style.textOverflow === 'ellipsis' && element.clientWidth >= 4 && element.scrollWidth > element.clientWidth + 1 && element.clientWidth < (parseFloat(style.fontSize) || 12) && /\S/.test(element.textContent ?? '')) violation('R-UI-143', `A truncated text is left ${element.clientWidth}px, less than one letter: a cut glyph`);
    if (element.matches('.cs-scrim')) {
      const box = element.getBoundingClientRect(), dialog = element.closest('.modal')?.getBoundingClientRect();
      if (dialog && (Math.abs(box.left - dialog.left) > 2 || Math.abs(box.right - dialog.right) > 2)) violation('R-UI-111', 'The dim over a dialog leaves part of it uncovered');
    }
    if (element.matches('.desktop-screen [data-desktop="retry"]')) {
      const luminance = value => {
        const rgb = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
        if (rgb?.length !== 3) return null;
        return rgb.map(channel => channel / 255).map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4).reduce((sum, channel, i) => sum + channel * [.2126, .7152, .0722][i], 0);
      };
      const foreground = luminance(style.color), background = luminance(style.backgroundColor);
      if (foreground !== null && background !== null && (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) < 4.5)
        violation('R-UI-22', 'Screen action has insufficient text contrast');
    }
    if (element.matches('.mp-add')) {
      const controls = [...element.children].filter(child => visible(child) && child.matches('input, .btn'));
      if (controls.length > 1 && Math.max(...controls.map(child => child.getBoundingClientRect().height)) - Math.min(...controls.map(child => child.getBoundingClientRect().height)) > 1)
        violation('R-UI-17', 'Adjacent import controls have different heights');
    }
    if (element.matches('.au-field')) {
      const controls = [...element.children].filter(child => visible(child) && child.matches('.sel, .mb-fin, .btn'));
      if (controls.length > 1 && controls.some(child => Math.abs(child.getBoundingClientRect().width - controls[0].getBoundingClientRect().width) > 1))
        violation('R-UI-17', 'Schedule controls in one column have different widths');
    }
    if (element.matches('.page-overview .kc-row')) {
      const label = element.querySelector('.kc-name'), keys = element.querySelector('.kc-keys');
      if (label && keys && Math.abs(label.getBoundingClientRect().top + label.getBoundingClientRect().height / 2 - keys.getBoundingClientRect().top - keys.getBoundingClientRect().height / 2) > 2)
        violation('R-UI-17', 'Shortcut label and keys wrap onto separate rows');
    }
    if (element.matches('.modal-body .purpose')) violation('R-UI-02', 'Settings subtitle repeats the pane purpose');
    if (element.matches('.ob-col > h2') && parseFloat(style.fontSize) < 22) violation('R-UI-37', 'Onboarding needs a large headline');
    if (element.matches('.ob-actions:not(.ob-pair) > .btn.pri') && box.width < element.parentElement.getBoundingClientRect().width * .6)
      violation('R-UI-37', 'Onboarding primary action must fill the action row');
    if (element.matches('.ob-actions.ob-pair')) {
      const [back, primary] = [element.querySelector(':scope > .btn:not(.pri)'), element.querySelector(':scope > .btn.pri')].map(button => button?.getBoundingClientRect());
      const foot = element.parentElement.getBoundingClientRect();
      if (!back || !primary || back.right > primary.left || primary.left - back.right > 24 || Math.abs(back.width - 36) > 1 || Math.abs(back.height - 36) > 1
        || Math.abs(primary.width - 48) > 1 || Math.abs(primary.height - 48) > 1 || Math.abs((back.top + back.bottom) / 2 - (primary.top + primary.bottom) / 2) > 1
        || Math.abs((back.left + primary.right) / 2 - (foot.left + foot.right) / 2) > 2)
        violation('R-UI-37', 'Onboarding step needs its two round buttons together in the middle, the way back at the left of the primary');
    }
    if (element.matches('.ob-item')) {
      const text = element.querySelector(':scope > .ob-tx'), control = element.querySelector(':scope > .ob-ctl');
      if (text && control && visible(control)) {
        const label = text.getBoundingClientRect(), side = control.getBoundingClientRect();
        if (side.left < label.right - 1 || side.right > box.right + 1 || side.top < box.top - 1 || side.bottom > box.bottom + 1)
          violation('R-UI-35', 'An onboarding choice keeps its control on the right of its name, inside its card');
      }
    }
    if (element.matches('.mc-source-list')) {
      const selected = element.querySelector('.mc-source[aria-pressed="true"]');
      if (selected && visible(selected)) {
        const row = selected.getBoundingClientRect();
        if (row.top < box.top - 1 || row.bottom > box.bottom + 1)
          violation('R-UI-01', 'Selected model source is clipped by its scrollport');
      }
      const footer = element.nextElementSibling;
      if (footer && visible(footer) && footer.getBoundingClientRect().top - box.bottom < 7)
        violation('R-UI-17', 'Model source action touches the final source row');
    }
    const marked = englishUI.length ? element.closest('[lang]') : null;
    const ownLanguage = Boolean(marked && marked !== doc.documentElement && !/^zh(?:-|$)/i.test(marked.getAttribute('lang') ?? ''));
    if (englishUI.length && !ownLanguage && element.closest('button, label, input, textarea, h1, h2, h3, [role="tab"], [role="menuitem"], .nav') && !element.closest('.message-text, .ans, .txt, .conversation-caption, .conversation-open, .owner-data') && !element.matches('.conversation-trigger')) {
      const copy = [...element.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent.trim());
      for (const attribute of ['aria-label', 'placeholder', 'title']) if (element.hasAttribute(attribute)) copy.push(element.getAttribute(attribute).trim());
      const productOrKeyName = /^(?:Raphael|OpenRouter|OpenAI|ChatGPT|Codex|Claude|Gemini|Antigravity|GitHub|Telegram|Google|Google Calendar|Notion|MCP|PDF|CLI|Right Alt|Alt|Ctrl|Esc)$/;
      if (copy.some(value => !productOrKeyName.test(value) && englishUI.includes(value))) violation('R-UI-14', 'English interface copy in a zh-TW window');
    }
    if (element.matches('[data-tooltip], [aria-describedby]')) {
      const custom = element.hasAttribute('data-tooltip') || (element.getAttribute('aria-describedby') ?? '').split(/\s+/).some(id => doc.getElementById(id)?.getAttribute('role') === 'tooltip');
      if (custom && (element.hasAttribute('title') || element.querySelector('svg title'))) violation('R-UI-26', 'Custom and native tooltip coexist');
    }
    if (element.matches('button.danger, button[data-row-action="delete"], button[data-row-action="rename"]') &&
        !element.matches('.member-msg > .msg[data-msg-kind="telegram"] > .slist > :is(.msg-head, .msg-person) > .ctl > button.btn.icon[data-msg="disconnect"]') &&
        !element.matches(soleDelete) &&
        !element.closest('[role="menu"], .menu, .action-row, .set-head, .svc-page .svc-card > .row > .ctl > .svc-remove, .modal-scrim:not([data-standalone]) .rules-row') &&
        element.closest('.mp-resource, .mb-routine, .mb-tool-row, .au-room-row, .mem-row, .rule-row, .rules-row, .word-row, .wrow, .history-row, .hrow, .mb-rt, .row, [role="listitem"]')) {
      violation('R-UI-11', 'Visible list-row delete or rename action');
    }
    if (element.matches('button') && destroysInTheOpen(element)) violation('R-UI-56', 'A button that clears, deletes or removes stands open on the page');
    if (element.matches('button.btn')) {
      const navigation = element.matches('.host-browser-strip .btn.host-browser-tab-button, .pending-questions > .pending-question, .conversation-trigger, .conversation-open, .ms-open, .mb-det .mb-rt, .mb-chat-choice, .mc-source, .room-row, .cs-open, .cs-main, .cs-acct-add, .skl-open, .skl-doc-open, .cs-have, .cs-viewall, .au-room-row > .btn:first-child, .event-open, .event-count, .menu-reactions .reaction, .reaction-bar .reaction, .ho-row, .ho-stat, .lib-row, .tpr-row, .steps-sum, .task-sum, .desktop-panel .desktop-screen > .btn.desktop-open') || element.closest('.mb-col, .mc-segments') || element.hasAttribute('aria-expanded') || element.matches('.conversation-card > .card-actions > .card-quiet');
      const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style[`border${side}Width`]) > 0 && !['transparent', 'rgba(0, 0, 0, 0)'].includes(style[`border${side}Color`]) && !['none', 'hidden'].includes(style[`border${side}Style`]));
      const headerRound = element.closest('.page-agent .mb-det-head, .page-agent .mb-head :is(.ra-tools, .mb-head-l, .room-picker), .lb-head, .room-side-thread > header, .desktop-panel[data-expanded] .desktop-dock, .ms-bar, .ms-cover');
      if (!floatingLatest && !headerRound && element.classList.contains('icon') && hasBorder) violation('R-UI-18', 'Icon button has a visible border');
      const routineNavigation = element.matches('.chat-message .routine-origin > button.routine-run-link[data-act="open-routine"], .ra-body > .routine-origin > button.routine-run-link[data-rz="open-task"]');
      const dockerSetupInChat = element.matches('.desktop-docker-setup > button.desktop-docker-help[data-docker-help]');
      const providerLink = element.matches('.pv-dialog .pv-label-row > button.pv-link[data-pv="docs"]');
      const filledOnFloat = !!element.closest('.modal, .mb-dialog, .cs-dialog, .menu') && !/rgba\(0, 0, 0, 0\)|transparent/.test(style.backgroundColor);
      if (!navigation && !routineNavigation && !dockerSetupInChat && !providerLink && !element.matches(".queued-actions > .btn:is([data-act=cancel-message], [data-act=send-now])") && !element.classList.contains('icon') && element.textContent.trim() && !hasBorder && !filledOnFloat) violation('R-UI-18', 'Text action button has no frame');
    }
    if (element.matches('.action-row')) {
      const buttons = [...element.querySelectorAll('button')].filter(visible);
      const primary = buttons.find(button => button.matches('.pri'));
      if (primary && buttons.some(button => button !== primary && button.getBoundingClientRect().right > primary.getBoundingClientRect().left + 1)) violation('R-UI-27', 'Primary action is not rightmost');
      const destructive = buttons.find(button => button.closest('.action-destructive'));
      if (destructive && buttons.some(button => button !== destructive && button.getBoundingClientRect().left < destructive.getBoundingClientRect().right - 1)) violation('R-UI-27', 'Destructive action is not leftmost');
    }
    checkMarkdown(element);
    if (element.matches('.work-time, .work-toggle, .step-ms') && /\b(?:NaN|Infinity)\b/.test(element.textContent)) invalidDurations.push(description);
    if (element.matches('select,input[type="time"],video[controls],audio[controls]')) nativeControls.push(description);
    const authored = element.matches(".key-context .key-name, .cs-info-row .v, .modal-body .data-record > .data-record-text, .owner-data, .template-path, .lib-title, .thread :is(.message-text, .message-code code, .message-table td, .message-table th) mark[data-find-match]") || element.closest("textarea, .checkpoint summary, .checkpoint pre code, .checkpoint-uncovered li");
    const strings = authored ? [] : [...element.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent);
    for (const attribute of ["aria-label", "title", "placeholder"]) if (element.hasAttribute(attribute) && !element.matches(".cmp-work, [data-act=project-menu]")) strings.push(element.getAttribute(attribute));
    for (const value of strings) for (const match of value.matchAll(keyPattern)) {
      if (element.matches('code[data-json-paths]') && /^(?:data|event)\./.test(match[1])) continue;
      if (element.matches(".skl-import-hint") && match[1] === "skills.sh") continue;
      if (/[\\/_-]/.test(value[match.index + match[0].indexOf(match[1]) - 1] ?? "")) continue;
      if (!namespaces.includes(match[1].split(".")[0]) || seenKeys.has(match[1])) continue;
      seenKeys.add(match[1]); missingI18nKeys.push({ ...description, key: match[1] });
    }
    if (allowed && !element.closest('.cmp-input, .message-link, .url-chip, .local-command, .message-code pre code, .msg .note code, .bot-scopes code, .mb-row-p, .rich-language, .message-diagram .diagram-view svg, .rich-view-dialog .diagram-view svg, .dl-code')) for (const value of strings) {
      let copy = productPattern ? value.replace(productPattern, "") : value;
      if (element.matches('[data-skl="pick-file"]')) copy = copy.replace(/\.(?:zip|tar\.gz|tgz|md)\b/g, "");
      for (const [word] of copy.replace(/\{input\}/g, "").replace(/https?:\/\/\S+|\S+\.(?:pdf|png|jpe?g|txt|md|csv|exe|com|dev|io)\b/gi, "").replace(keyPattern, "").replace(IANA_ZONE_ID, "").matchAll(/[A-Za-z]{2,}/g)) {
        if (allowed.has(word.toLowerCase()) || seenWords.has(word)) continue;
        seenWords.add(word); mixedLanguage.push({ ...description, word });
      }
    }
  }
  for (const orphan of overflowOrphans) productRules.push({ ...orphan, rule: 'R-UI-44', reason: 'A ⋯ button that a right click on its row does not reach' });
  for (const element of doc.body.querySelectorAll('[hidden]')) {
    if (element.namespaceURI === 'http://www.w3.org/2000/svg' || element.getAttribute('hidden') === 'until-found') continue;
    const style = win.getComputedStyle(element);
    if (element.matches('iframe[data-desktop-stream]') && style.visibility === 'hidden') continue;
    const { display } = style;
    if (display !== 'none' && (display === 'contents' ? element.parentElement?.getClientRects().length : element.getClientRects().length)) productRules.push({ ...describe(element), rule: 'R-UI-140', reason: `An element with the hidden attribute is drawn (display: ${display})` });
  }
  const parsed = value => {
    const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
    const srgb = /^color\(srgb ([^)]+)\)$/.exec(value);
    if (!rgb && !srgb) return null;
    const parts = (rgb ?? srgb)[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) return null;
    const scale = srgb ? 255 : 1;
    return { r: parts[0] * scale, g: parts[1] * scale, b: parts[2] * scale, a: parts[3] ?? 1 };
  };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const luminance = ({ r, g, b }) => [r, g, b].map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const groundOf = style => {
    if (!style.backgroundImage || style.backgroundImage === "none") return [parsed(style.backgroundColor)];
    const [, stops] = /^linear-gradient\(((?:(?:rgba?|color)\([^()]*\)(?:, )?)+)\)$/.exec(style.backgroundImage) ?? [];
    const colors = stops?.match(/(?:rgba?|color)\([^()]*\)/g).map(parsed) ?? [];
    return colors.length && colors.every(color => color?.a === 1) ? colors : null;
  };
  const backdrops = element => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const ground = groundOf(win.getComputedStyle(node));
      if (!ground) return [];
      if (ground.length > 1) return ground.map(stop => [...layers, stop].reduceRight((below, top) => over(top, below)));
      const [color] = ground;
      if (color && color.a > 0) { layers.push(color); if (color.a === 1) break; }
    }
    return layers.length && layers[layers.length - 1].a === 1 ? [layers.reduceRight((below, top) => over(top, below))] : [];
  };
  for (const list of doc.querySelectorAll('.slist')) {
    if (!visible(list) || !onScreen(list)) continue;
    const rows = [...list.querySelectorAll(':scope > .row:not(.row-model)')].filter(row => visible(row) && row.querySelector(':scope > .lbl') && row.querySelector(':scope > .ctl')).map(row => {
      const label = row.querySelector(':scope > .lbl').getBoundingClientRect(), control = row.querySelector(':scope > .ctl').getBoundingClientRect();
      return { row, stacked: control.left < label.right - 1 && control.top >= label.top + 4 };
    });
    if (rows.some(item => item.stacked) && rows.some(item => !item.stacked)) {
      for (const { row } of rows.filter(item => item.stacked)) productRules.push({ ...describe(row), rule: 'R-UI-144', reason: 'A row of a settings card drops its control under its label while another row of the same card keeps its control beside its label' });
    }
  }
  const chromeBar = doc.querySelector('.window-chrome');
  const DIMS = '.mb-scrim:not(.cr-scrim), .modal-scrim, .cs-scrim, .sidebar-scrim, .mb-det-scrim, .menu.side-search';
  const dimmed = chromeBar && [...doc.querySelectorAll(DIMS)].some(visible);
  if (chromeBar && dimmed && doc.documentElement.dataset.desktopExpanded === undefined) {
    const own = parsed(win.getComputedStyle(chromeBar).backgroundColor), bar = chromeBar.getBoundingClientRect();
    const under = typeof doc.elementFromPoint === 'function' && [bar.left + 24, (bar.left + bar.right) / 2].every(x => {
      const top = doc.elementFromPoint(x, bar.top + 3);
      return !!top && !chromeBar.contains(top) && !!top.closest(DIMS);
    });
    if (own && own.a > 0 && !under) productRules.push({ ...describe(chromeBar), rule: 'R-UI-141', reason: 'A dialog dims the window but the caption strip keeps a surface of its own, so it stays bright over the dim' });
  }
  if (chromeBar && !dimmed && typeof doc.elementsFromPoint === 'function' && doc.documentElement.dataset.windowModal !== 'true' && !doc.querySelector('.media-lightbox')) {
    const bar = chromeBar.getBoundingClientRect();
    const surfaceAt = (x, y) => {
      const layers = [];
      let big = null, owner = null;
      for (const element of doc.elementsFromPoint(x, y)) {
        if (element.localName === 'img') return null;
        const style = win.getComputedStyle(element);
        if (style.backgroundImage && style.backgroundImage !== 'none') return null;
        const color = parsed(style.backgroundColor);
        if (!color || color.a <= 0) continue;
        layers.push(color);
        const rect = element.getBoundingClientRect();
        if (color.a === 1) { big = rect.width >= 160 && rect.height >= 120; owner = element; break; }
      }
      if (!big) return null;
      surfaceAt.owner = owner;
      return layers.reduceRight((below, top) => over(top, below));
    };
    const scrollerOf = element => {
      for (let node = element; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) if (['auto', 'scroll'].includes(win.getComputedStyle(node).overflowY)) return node;
      return null;
    };
    const apart = [];
    for (let x = bar.left + 24; x < bar.right - 24; x += 48) {
      const top = surfaceAt(x, bar.top + 3), topOwner = surfaceAt.owner, below = surfaceAt(x, bar.bottom + 4), belowOwner = surfaceAt.owner;
      if (!top || !below || Math.max(Math.abs(top.r - below.r), Math.abs(top.g - below.g), Math.abs(top.b - below.b)) < 2) continue;
      const topStack = doc.elementsFromPoint(x, bar.top + 3), belowStack = doc.elementsFromPoint(x, bar.bottom + 4);
      const topScroller = scrollerOf(topOwner), belowScroller = scrollerOf(belowOwner);
      if ((belowScroller && topStack.includes(belowScroller)) || (topScroller && belowStack.includes(topScroller))) continue;
      apart.push(Math.round(x));
    }
    if (apart.length) productRules.push({ ...describe(chromeBar), rule: 'R-UI-141', reason: `The caption strip is a block of another colour than the surface just below it, at x = ${apart.join(', ')}` });
  }
  const hasText = element => [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
  const marks = element => [...(hasText(element) ? [element] : []), ...element.querySelectorAll("*")].filter(node => (hasText(node) || node.matches("svg.i")) && visible(node));
  const quiet = element => element.closest(":disabled, [aria-disabled='true'], [inert], .message-code") ||
    element.closest('.desktop-screen') && !element.closest('.missing-note');
  const unreadable = (foreground, background) => foreground && background && foreground.a > 0.1 && ratio(over(foreground, background), background) < 3;
  const seenContrast = new Set();
  const reportContrast = (key, element, state) => {
    if (seenContrast.has(key)) return;
    seenContrast.add(key);
    productRules.push({ ...describe(element), rule: "R-UI-52", reason: `Text or icon is unreadable ${state}` });
  };
  for (const element of doc.body.querySelectorAll("*")) {
    if (!hasText(element) || element.matches("script, style, option") || !visible(element) || !onScreen(element) || quiet(element)) continue;
    const ink = parsed(win.getComputedStyle(element).color);
    if (backdrops(element).some(background => unreadable(ink, background))) reportContrast(`rest:${element.className}`, element, "at rest");
  }
  const specificity = selector => [(selector.match(/#[\w-]+/g) ?? []).length, (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!not|is|where)[\w-]+/g) ?? []).length, (selector.replace(/\[[^\]]+\]|\.[\w-]+|#[\w-]+|:[\w-]+/g, " ").match(/[a-z][\w-]*/gi) ?? []).length];
  const beats = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };
  const hovered = new Map();
  const collect = rules => {
    for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) {
        if (!rule.media || win.matchMedia(rule.media.mediaText).matches) collect(rule.cssRules);
        continue;
      }
      if (!rule.selectorText?.includes(":hover")) continue;
      const fill = rule.style.backgroundColor || rule.style.background, ink = rule.style.color;
      if (!fill && !ink) continue;
      for (const selector of rule.selectorText.split(/,(?![^(]*\))/)) {
        if (!selector.includes(":hover")) continue;
        let matches;
        try { matches = doc.querySelectorAll(selector.replace(/:hover/g, ":is(*)").trim()); } catch { continue; }
        const weight = specificity(selector);
        for (const element of matches) {
          const entry = hovered.get(element) ?? {};
          if (fill && (!entry.fill || beats(weight, entry.fill.weight))) entry.fill = { value: fill, weight, selector };
          if (ink && (!entry.ink || beats(weight, entry.ink.weight))) entry.ink = { value: ink, weight };
          hovered.set(element, entry);
        }
      }
    }
  };
  for (const sheet of doc.styleSheets ?? []) { try { collect(sheet.cssRules); } catch { } }
  const resolved = (element, property, value) => {
    const probe = doc.createElement("i");
    probe.style.display = "none";
    probe.style[property] = value;
    if (!probe.style[property]) return null;
    element.append(probe);
    const color = parsed(win.getComputedStyle(probe)[property]);
    probe.remove();
    return color;
  };
  for (const [element, { fill, ink }] of hovered) {
    if (!fill || !visible(element) || !onScreen(element) || quiet(element)) continue;
    const surface = resolved(element, "backgroundColor", fill.value.split(/\s+(?![^(]*\))/)[0]);
    const grounds = element.parentElement ? backdrops(element.parentElement) : [];
    if (!surface || !grounds.length) continue;
    const under = grounds.map(ground => over(surface, ground));
    const forced = ink && resolved(element, "color", ink.value);
    for (const mark of marks(element)) {
      const foreground = mark === element && forced ? forced : forced && win.getComputedStyle(mark).color === win.getComputedStyle(element).color ? forced : parsed(win.getComputedStyle(mark).color);
      let onOwnSurface = false;
      for (let node = mark; node && node !== element; node = node.parentElement) if (parsed(win.getComputedStyle(node).backgroundColor)?.a > 0.5) onOwnSurface = true;
      if (onOwnSurface) continue;
      if (under.some(background => unreadable(foreground, background))) { reportContrast(`hover:${fill.selector}`, element, `under the pointer (${fill.selector.trim()})`); break; }
    }
  }
  const lit = fill => !!fill && !/^(?:transparent|none|rgba\(0, 0, 0, 0\))$/.test(fill.value.trim());
  for (const row of doc.body.querySelectorAll('*')) {
    const main = [...row.children].find(child => child.matches('button.btn:not(.tg):not(.icon)'));
    const toggle = main && [...row.children].find(child => child.matches('.tg'));
    if (!toggle || !visible(row) || !visible(main) || !visible(toggle) || !onScreen(row)) continue;
    if (lit(hovered.get(main)?.fill) && !lit(hovered.get(row)?.fill))
      productRules.push({ ...describe(main), rule: 'R-UI-157', reason: `The row's button lights alone under the pointer, its switch outside the fill (${hovered.get(main).fill.selector.trim()})` });
  }
  const shown = element => visible(element) && onScreen(element);
  const centreY = box => box.top + box.height / 2;
  const centreX = box => box.left + box.width / 2;
  for (const toggle of doc.querySelectorAll(".tg")) {
    if (!shown(toggle)) continue;
    const box = toggle.getBoundingClientRect();
    for (let row = toggle.parentElement; row && row !== doc.body; row = row.parentElement) {
      const style = win.getComputedStyle(row);
      const singleLine = style.display.includes("flex") && !style.flexDirection.startsWith("column");
      const grid = style.display.includes("grid");
      const namedRow = row.matches('[role="row"], .row, [data-row]');
      if (row === toggle.parentElement || singleLine || grid || namedRow) {
        const controls = [...row.querySelectorAll(PRESSABLE)].filter(control => !control.contains(toggle) && !toggle.contains(control) && shown(control)
          && !control.matches(".close-button"));
        const after = controls.find(control => {
          const rect = control.getBoundingClientRect();
          return centreX(rect) > centreX(box) + 1 && Math.abs(centreY(rect) - centreY(box)) < Math.max(rect.height, box.height) / 2;
        });
        if (after) {
          productRules.push({ ...describe(toggle), rule: "R-UI-178", reason: `A control stands to the right of the switch (${describe(after).label ?? describe(after).class})` });
          break;
        }
      }
      if (grid || namedRow || row.matches(`${PRESSABLE}, header, form, section, [role="dialog"]`) || style.flexDirection.startsWith("column")) break;
    }
  }
  const DIALOG = '.modal, .mb-dialog, .cs-dialog';
  const headerSelector = 'header, [role="banner"], .mb-dlg-head, .cs-dlg-head, .mb-det-head, .dialog-header, .modal-header, [data-dialog-header]';
  const frame = button => {
    const style = win.getComputedStyle(button);
    return [style.borderTopLeftRadius, style.borderTopWidth, style.borderTopStyle, style.borderTopColor, style.boxShadow];
  };
  const roundPlace = button => {
    const box = button.getBoundingClientRect();
    return button.matches("button.close-button") && button.querySelector("svg") && Math.abs(box.width - 36) <= 1 && Math.abs(box.height - 36) <= 1
      && parseFloat(win.getComputedStyle(button).borderTopLeftRadius) >= box.height / 2;
  };
  for (const dialog of doc.querySelectorAll(DIALOG)) {
    if (!shown(dialog)) continue;
    const around = dialog.getBoundingClientRect(), closes = [...dialog.querySelectorAll(".close-button")].filter(close => close.closest(DIALOG) === dialog && shown(close));
    const report = (element, reason) => productRules.push({ ...describe(element), rule: "R-UI-179", reason });
    if (closes.length > 1) report(closes[1], "A dialog has more than one close");
    for (const close of closes) {
      const box = close.getBoundingClientRect(), style = win.getComputedStyle(close);
      if (!roundPlace(close)) report(close, "The dialog's close is not the shared round button");
      if (Math.abs(around.right - centreX(box) - (centreY(box) - around.top)) > 2 || around.right - centreX(box) > 34) report(close, "The close stands away from its dialog's top right corner");
      if (!close.matches(":hover, :focus-visible") && (style.boxShadow && style.boxShadow !== "none" || (parsed(style.backgroundColor)?.a ?? 0) > 0)) report(close, "The dialog's close has a ground of its own at rest");
    }
  }
  for (const header of doc.querySelectorAll(headerSelector)) {
    if (!shown(header)) continue;
    const title = [...header.querySelectorAll('h1, h2, h3, [role="heading"], .card-title')].find(shown);
    const back = [...header.querySelectorAll(".back-button:not(.back-link)")].find(shown);
    const controls = [...header.querySelectorAll('button, [role="button"], a[href]')].filter(shown);
    const closes = header.closest(DIALOG) ? [] : controls.filter(control => control.matches(".close-button") || /^[×✕✖✗]$/.test(control.textContent.trim())
      || control.querySelector('svg path[d="M18 6 6 18"]'));
    const report = (element, reason) => productRules.push({ ...describe(element), rule: "R-UI-179", reason });
    for (const close of closes) {
      const box = close.getBoundingClientRect(), rim = frame(close);
      if (!roundPlace(close)) report(close, "The header close is not the shared round button");
      const other = back?.getBoundingClientRect();
      if (other && (Math.abs(box.width - other.width) > 1 || Math.abs(box.height - other.height) > 1
        || frame(back).some((value, i) => value !== rim[i]) || Math.abs(centreY(box) - centreY(other)) > 1)) {
        report(close, "The header close and back differ in size, frame or vertical centre");
      }
      if (!other && title && Math.abs(centreY(box) - centreY(title.getBoundingClientRect())) > 1)
        report(close, "The header close does not share the title's vertical centre");
    }
    if (header.closest('[role="dialog"], dialog')) {
      for (const node of [header, ...header.querySelectorAll("*")]) {
        if (node.closest('button, [role="button"], a[href]') || !shown(node)) continue;
        if ([...node.childNodes].some(child => child.nodeType === 3 && /^[×✕✖✗]$/.test(child.textContent.trim())))
          report(node, "A bare close glyph stands in a dialog header");
      }
    }
  }
  const HOVER_TEXT_GAP = 6, HOVER_ROW_MIN = 80;
  for (const [element, { fill }] of hovered) {
    if (!fill || /^(?:transparent|none)$/.test(fill.value.trim()) || !visible(element) || !onScreen(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width < HOVER_ROW_MIN || element.matches("input, textarea")) continue;
    let left = Infinity, right = -Infinity;
    const range = doc.createRange(), walker = doc.createTreeWalker(element, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || !visible(node.parentElement)) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects?.() ?? []) {
        let end = rect.right;
        for (let parent = node.parentElement; parent && parent !== element; parent = parent.parentElement)
          if (/hidden|clip/.test(win.getComputedStyle(parent).overflowX)) end = Math.min(end, parent.getBoundingClientRect().right);
        left = Math.min(left, rect.left); right = Math.max(right, end);
      }
    }
    if (left === Infinity) continue;
    const cutOff = element.scrollWidth > element.clientWidth + 1;
    if (left - box.left < HOVER_TEXT_GAP || (!cutOff && box.right - right < HOVER_TEXT_GAP))
      productRules.push({ ...describe(element), rule: "R-UI-53", reason: `Words ${Math.round(left - box.left)}px and ${Math.round(box.right - right)}px from the edges of a hover fill (${fill.selector.trim()})` });
  }
  const lightEdges = [];
  if (doc.documentElement.dataset.theme === 'dark') {
    for (const element of doc.body.querySelectorAll('*')) {
      if (element.namespaceURI === 'http://www.w3.org/2000/svg' || !visible(element) || !onScreen(element)) continue;
      if (element.closest('.toast, svg, img, canvas, video, iframe, [class*="slime"], .mono, .logo')) continue;
      const style = win.getComputedStyle(element), box = element.getBoundingClientRect();
      if (box.width < 12 || box.height < 12) continue;
      const edge = ['Top', 'Right', 'Bottom', 'Left'].map(side => ({ w: parseFloat(style[`border${side}Width`]), c: parsed(style[`border${side}Color`]), s: style[`border${side}Style`] }))
        .find(item => item.w > 0 && item.s !== 'none' && item.c && item.c.a > 0.3 && luminance(item.c) > 0.45);
      const fill = parsed(style.backgroundColor);
      if (edge) lightEdges.push({ ...describe(element), what: 'border' });
      else if (fill && fill.a > 0.5 && luminance(fill) > 0.5 && box.width * box.height > 600) lightEdges.push({ ...describe(element), what: 'surface' });
    }
  }
  const documentWidth = Math.max(doc.documentElement.scrollWidth, doc.body.scrollWidth);
  return { horizontalOverflow: { document: documentWidth > viewport.width + 1, documentWidth, viewportWidth: viewport.width, elements: horizontalOverflow }, outsideViewport, missingI18nKeys, nativeControls, invalidDurations, mixedLanguage, rawMarkdown, productRules, clippedText, lightEdges };
}

export function failedChecks(result) {
  return result.runtimeErrors.length > 0 || result.horizontalOverflow.document || result.horizontalOverflow.elements.length > 0 || result.outsideViewport.length > 0 || result.missingI18nKeys.length > 0 || result.nativeControls.length > 0 || (result.invalidDurations?.length ?? 0) > 0 || (result.mixedLanguage?.length ?? 0) > 0 || (result.rawMarkdown?.length ?? 0) > 0 || (result.productRules?.length ?? 0) > 0;
}
