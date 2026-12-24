export function panelCards(name) {
  const require = (condition, message) => { if (!condition) throw new Error(`${name}: ${message}`); };
  const visible = element => element && element.checkVisibility() && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
  const panel = document.querySelector('.mb-det');
  const sections = [...panel.querySelectorAll('.mb-tab-body > section, .mb-tab-body .lib-group')].filter(visible), cards = [];
  require(!name.includes('details') || sections.length >= 1, 'Details has its sections');
  for (const section of sections) {
    const head = section.querySelector(':scope > .mb-dh'), card = section.querySelector(':scope > .mb-card');
    require(visible(head) && visible(card) && [...section.children].map(node => node === head ? 'label' : node === card ? 'card' : 'other').join() === 'label,card', `a section is its label over its one card (${[...section.children].map(node => node.className)})`);
    cards.push([head, card]);
  }
  const markCentre = 22, markColumn = 22, wordsStart = 41;
  const kinds = [
    { kind: 'a routine', selector: '.mb-routine-row', least: 56, line: 18 },
    { kind: 'a chat platform or a person', selector: '.slist > .row:is(.msg-head, .msg-person)', least: 40 },
    { kind: "a Library row", selector: '.lib-row', least: 36 },
  ];
  const edge = cards[0]?.[1].getBoundingClientRect(), first = cards[0] && getComputedStyle(cards[0][1]);
  for (const [head, card] of cards) {
    const box = card.getBoundingClientRect(), style = getComputedStyle(card);
    require(Math.abs(box.left - edge.left) <= 1 && Math.abs(box.right - edge.right) <= 1, `the cards are one width (${Math.round(box.left)}-${Math.round(box.right)} vs ${Math.round(edge.left)}-${Math.round(edge.right)})`);
    require(style.backgroundColor === first.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.borderTopWidth === first.borderTopWidth && ["1px", "0.5px"].includes(style.borderTopWidth) && style.borderTopColor === first.borderTopColor && style.borderTopLeftRadius === first.borderTopLeftRadius && parseFloat(style.borderTopLeftRadius) >= 11, 'the cards share one frame, fill and corner');
    require(parseFloat(style.paddingLeft) === (card.matches('.lib-card') ? 4 : card.matches('.mp-empty, .mb-card-wait') ? 12 : 0), `only the Library's card and one line of words have padding of their own (${style.paddingLeft})`);
    const label = getComputedStyle(head), labelAt = head.getBoundingClientRect().left + parseFloat(label.borderLeftWidth) + parseFloat(label.paddingLeft) - box.left;
    require(Math.abs(labelAt - (markCentre - markColumn / 2)) <= 1, `a label starts on the left edge of the marks' column (${Math.round(labelAt * 10) / 10} px inside its card)`);
    for (const mark of [...card.querySelectorAll('.routine-sentence > .i, .msg-name > :first-child, .msg-avatar, .lib-icon')].filter(visible)) {
      const at = mark.getBoundingClientRect(), centre = at.left + at.width / 2 - box.left;
      require(Math.abs(centre - markCentre) <= 1, `a mark is centred ${markCentre} px from its card's edge (${Math.round(centre * 10) / 10})`);
    }
    for (const row of [...card.querySelectorAll('.mb-routine-row, .slist > .row, .slist > .note, .sgroup > .foot, .lib-row')].filter(visible)) {
      const words = ['.mb-rt-main', '.lib-title', '.msg-bot', '.msg-code', '.msg-who', '.lbl'].map(selector => row.querySelector(selector)).find(visible) ?? row;
      const start = words.getBoundingClientRect().left + (words === row ? parseFloat(getComputedStyle(row).paddingLeft) : 0) - box.left;
      require(Math.abs(start - wordsStart) <= 1, `the words of every row start ${wordsStart} px from their card's edge (${words.textContent.trim().slice(0, 24)}: ${Math.round(start * 10) / 10})`);
    }
    for (const { kind, selector, least, line } of kinds) for (const row of [...card.querySelectorAll(selector)].filter(visible)) {
      const height = row.getBoundingClientRect().height, wanted = line ? least + line * Math.max(0, Math.round((height - least) / line)) : least;
      require(Math.abs(height - wanted) <= 1, `${kind} is ${wanted} px high (${Math.round(height * 10) / 10})`);
    }
    for (const toggle of card.querySelectorAll('.tg')) require(Math.abs(toggle.offsetWidth - 32) < 1 && Math.abs(toggle.offsetHeight - 20) < 1, `a switch in the panel is 32 by 20 (${toggle.offsetWidth} by ${toggle.offsetHeight})`);
    require(card.scrollWidth <= card.clientWidth + 1, 'a card holds its rows without overflow');
  }
  return { check: 'panel-cards', cards: cards.length };
}
