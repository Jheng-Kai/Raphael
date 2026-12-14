import { scene, wait, check, room, click } from "./steps.mjs";
export default [
  ...["forecast", "board", "chart-bar", "chart-line", "invalid"].map(kind =>
    scene(`form-${kind}`, `Answer form ${kind} in the real conversation`, [wait(kind === "invalid" ? '.message-code' : `.message-${kind.startsWith("chart") ? "chart" : kind}`), check(`form-${kind}`)], { richReply: `form-${kind}` })),
  scene("form-forecast-full", "A full forecast: now, the hours ahead, rain chances, each day's range and the source", [wait('.message-forecast .wx-now'), check("form-forecast"), check("form-forecast-full")], { richReply: "form-forecast-full" }),
  scene("form-map", "A map card: every place marked in one view, the rows under it, and no tile before the load button", [wait('.message-map .map-marks'), check("form-map")], { richReply: "form-map" }),
  scene("form-map-loaded", "A map card after the load button: the view's own tiles under the marks, the credit, and no tile asked for twice", [wait('.message-map .map-marks'), click('[data-rich-act="load-map"]'), wait('.map-tiles > img:nth-child(12)'), wait('.map-credit:not([hidden])'), check("form-map-loaded")], { richReply: "form-map" }),
  scene("form-streaming", "A form still arriving is a quiet pending card, never half its JSON", [wait('.answer-form-pending'), check("form-streaming")], { richReply: "form-streaming", richRunning: true }),
  scene("form-truncated", "A reply that ended inside a form keeps its source to read and copy", [wait('.message-code'), check("form-truncated")], { richReply: "form-streaming" }),
  scene("form-room", "Group messages share the same answer forms", [room(1), wait('.message-forecast'), wait('.message-board'), wait('.message-chart'), check("form-room")], { richReply: "form-room" }),
];
