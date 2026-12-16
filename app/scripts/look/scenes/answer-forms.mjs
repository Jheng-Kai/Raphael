import { scene, wait, check, room, member, hover, click, type, scroll } from "./steps.mjs";
export default [
  ...["stock", "holdings", "spending", "balances", "transactions", "scores"].map(kind =>
    scene(`form-${kind}`, `Answer form ${kind} with rows the owner can quote`, [wait(`.message-${kind} [data-point]`), check(`form-${kind}`), check("reply-measure")], { richReply: `form-${kind}` })),
  ...["forecast", "board", "chart-bar", "chart-line", "invalid"].map(kind =>
    scene(`form-${kind}`, `Answer form ${kind} in the real conversation`, [wait(kind === "invalid" ? '.message-code' : `.message-${kind.startsWith("chart") ? "chart" : kind}`), check(`form-${kind}`)], { richReply: `form-${kind}` })),
  scene("form-forecast-full", "A full forecast: now, the hours ahead, rain chances, each day's range and the source", [wait('.message-forecast .wx-now'), check("form-forecast"), check("form-forecast-full"), check("reply-measure")], { richReply: "form-forecast-full" }),
  ...["products", "products-wide", "products-compare", "shipment", "places", "places-row"].map(kind =>
    scene(`form-${kind}`, `Shopping and place cards, ${kind}`, [
      wait(`.message-${kind.split("-")[0]} .shop-photo > img`),
      ...(kind === "products-wide" ? [{ ...scroll(".message-products .shop-wide"), block: "center" }] : []),
      check(`form-${kind}`), check("reply-measure"),
    ], { richReply: `form-${kind}` })),
  scene("form-flights", "Both flight lists with the first fare rules and fees open", [wait('.message-flights .trip-row'), click('[data-rich-act="trip-rules"]'), wait('.trip-rules:not([hidden])'), check("form-flights"), check("reply-measure")], { richReply: "form-flights" }),
  scene("form-hotels", "A stay with its second picture, nightly rate and total", [wait('.message-hotels .trip-row'), click('[data-trip-step="1"]'), wait('.trip-picture:nth-child(2):not([hidden])'), check("form-hotels"), check("reply-measure")], { richReply: "form-hotels" }),
  scene("form-cars", "Rental cars with collection hours and payment terms", [wait('.message-cars .trip-row a[href^="tel:"]'), check("form-cars"), check("reply-measure")], { richReply: "form-cars" }),
  scene("form-events", "A film with every screening of the first day revealed", [wait('.message-events .trip-more'), click('.trip-day .trip-more'), wait('.trip-day time:nth-child(9):not([hidden])'), check("form-events"), check("reply-measure")], { richReply: "form-events" }),
  scene("form-map", "A map card shows its tiles and marks at once with the places listed below", [wait('.message-map .map-tiles > img:nth-child(12)'), check("form-map")], { richReply: "form-map" }),
  scene("form-map-loaded", "The view's own tiles cover the map under the marks with the credit in sight", [wait('.map-tiles > img:nth-child(12)'), wait('.map-credit:not([hidden])'), check("form-map-loaded")], { richReply: "form-map" }),
  scene("form-map-point", "Pointing at a place puts 關於『X』 above the composer and keeps the words already typed", [wait('.message-map .map-row'), type('.cmp-input', "哪一間有游泳池"), click('.message-map .map-row:nth-child(4) .map-from'), wait('.cmp-quote:not([hidden]) .quote-author'), check("form-map-point")], { richReply: "form-map" }),
  scene("form-table-sorted", "Pressing a column's name sorts the table by that column and marks it", [wait('.message-table th[data-col="1"]'), click('.message-table th[data-col="1"]'), wait('.message-table th[aria-sort="ascending"]'), check("form-table-sorted"), check("reply-measure")], { richReply: "form-table" }),
  scene("form-table-chart", "A table with a column of numbers turns into a bar chart of that column and back", [wait('.message-table [data-rich-act="table-chart"]'), click('.message-table [data-rich-act="table-chart"]'), wait('.table-chart:not([hidden]) rect'), check("form-table-chart"), check("reply-measure")], { richReply: "form-table" }),
  scene("form-tasks", "A checklist in a reply can be ticked", [wait('.message-task > input'), click('.message-task:first-child > input'), check("form-tasks"), check("reply-measure")], { richReply: "form-table" }),
  scene("form-streaming", "A form still arriving is a quiet pending card, never half its JSON", [wait('.answer-form-pending'), check("form-streaming")], { richReply: "form-streaming", richRunning: true }),
  scene("form-truncated", "A reply that ended inside a form keeps its source to read and copy", [wait('.message-code'), check("form-truncated")], { richReply: "form-streaming" }),
  scene("form-code-diagram", "Code and a rendered diagram share the bubble edge beside a wider table", [
    wait('.message-code:not(.message-diagram)'), scroll(".message-diagram"), wait('.message-diagram[data-diagram-state="rendered"]'), check("reply-measure"),
  ], { richReply: true }),
  scene("form-member", "A long member reply and its forecast share an edge", [member(1), wait('.message-forecast .wx-now'), scroll('.chat-message[data-reply] .ans-line'), hover('.chat-message[data-reply] .ans-line > .ans'), check("reply-measure")], { richReply: "form-forecast-full" }),
  scene("form-hotels-row", "Four stays scroll inside the hotel card", [wait('.message-hotels .trip-rail .trip-row:nth-child(4)'), check("form-hotels"), check("reply-measure")], { richReply: "form-hotels-row" }),
  scene("form-side-thread", "A side thread measures the forecast from its own text column", [
    room(1), wait(".au-room-thread .message-forecast"), hover(".au-room-thread .ra .chat-message"),
    click('.au-room-thread [data-room-act="thread"]'), wait(".room-side-thread .message-forecast"), hover(".room-side-thread .ans-line > .ans"), check("reply-measure"),
  ], { chatMetadata: "room", richReply: "form-forecast-full" }),
  scene("form-room", "Group messages share the same answer forms", [room(1), wait('.message-forecast'), wait('.message-board'), wait('.message-chart'), hover('.au-room-thread [data-room-message="702"] .ans'), check("form-room")], { richReply: "form-room" }),
];
