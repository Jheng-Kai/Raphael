import { scene, wait, check, room, click, type } from "./steps.mjs";
export default [
  ...["stock", "holdings", "spending", "balances", "transactions", "scores"].map(kind =>
    scene(`form-${kind}`, `Answer form ${kind} with rows the owner can quote`, [wait(`.message-${kind} [data-point]`), check(`form-${kind}`)], { richReply: `form-${kind}` })),
  ...["forecast", "board", "chart-bar", "chart-line", "invalid"].map(kind =>
    scene(`form-${kind}`, `Answer form ${kind} in the real conversation`, [wait(kind === "invalid" ? '.message-code' : `.message-${kind.startsWith("chart") ? "chart" : kind}`), check(`form-${kind}`)], { richReply: `form-${kind}` })),
  scene("form-forecast-full", "A full forecast: now, the hours ahead, rain chances, each day's range and the source", [wait('.message-forecast .wx-now'), check("form-forecast"), check("form-forecast-full")], { richReply: "form-forecast-full" }),
  ...["products", "products-wide", "products-compare", "shipment", "places", "places-row"].map(kind =>
    scene(`form-${kind}`, `Shopping and place cards, ${kind}`, [wait(`.message-${kind.split("-")[0]} .shop-photo > img`), check(`form-${kind}`)], { richReply: `form-${kind}` })),
  scene("form-map", "A map card: every place marked in one view, the rows under it, and no tile before the load button", [wait('.message-map .map-marks'), check("form-map")], { richReply: "form-map" }),
  scene("form-map-loaded", "A map card after the load button: the view's own tiles under the marks, the credit, and no tile asked for twice", [wait('.message-map .map-marks'), click('[data-rich-act="load-map"]'), wait('.map-tiles > img:nth-child(12)'), wait('.map-credit:not([hidden])'), check("form-map-loaded")], { richReply: "form-map" }),
  scene("form-map-point", "Pointing at a place puts 關於『X』 above the composer and keeps the words already typed", [wait('.message-map .map-row'), type('.cmp-input', "哪一間有游泳池"), click('.message-map .map-row:nth-child(4) .map-from'), wait('.cmp-quote:not([hidden]) .quote-author'), check("form-map-point")], { richReply: "form-map" }),
  scene("form-table-sorted", "Pressing a column's name sorts the table by that column and marks it", [wait('.message-table th[data-col="1"]'), click('.message-table th[data-col="1"]'), wait('.message-table th[aria-sort="ascending"]'), check("form-table-sorted")], { richReply: "form-table" }),
  scene("form-table-chart", "A table with a column of numbers turns into a bar chart of that column and back", [wait('.message-table [data-rich-act="table-chart"]'), click('.message-table [data-rich-act="table-chart"]'), wait('.table-chart:not([hidden]) rect'), check("form-table-chart")], { richReply: "form-table" }),
  scene("form-tasks", "A checklist in a reply can be ticked", [wait('.message-task > input'), click('.message-task:first-child > input'), check("form-tasks")], { richReply: "form-table" }),
  scene("form-streaming", "A form still arriving is a quiet pending card, never half its JSON", [wait('.answer-form-pending'), check("form-streaming")], { richReply: "form-streaming", richRunning: true }),
  scene("form-truncated", "A reply that ended inside a form keeps its source to read and copy", [wait('.message-code'), check("form-truncated")], { richReply: "form-streaming" }),
  scene("form-room", "Group messages share the same answer forms", [room(1), wait('.message-forecast'), wait('.message-board'), wait('.message-chart'), check("form-room")], { richReply: "form-room" }),
];
