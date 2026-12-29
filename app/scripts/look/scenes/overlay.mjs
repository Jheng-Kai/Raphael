import { scene, check } from "./steps.mjs";

export default [{
  ...scene("overlay-mic-quiet", "A recording whose microphone gives no sound says so beside the listening emblem while it goes on", [
    { action: "advance-time", ms: 1500 }, check("overlay-mic-quiet"),
    { action: "overlay-event", event: { type: "frameprobe", id: 990001, hidden: false, watch_end: false } },
    { action: "advance-time", ms: 300 }, check("overlay-frame-ack"),
  ], { overlayEvents: [
    { type: "settings", px: 96, subtitles: "on", language: "zh-TW" },
    { type: "show", mode: "listening" },
    { type: "level", value: 0 },
    { type: "show", mode: "listening", line: "《告。未收到聲音。麥克風可能已靜音。》" },
  ] }), entry: "overlay.html", ready: ".subs.on .sub-line",
}, {
  ...scene("overlay-mic-heard", "Once the microphone gives sound the line beside the listening emblem goes and the ring follows the voice", [
    { action: "advance-time", ms: 1500 }, check("overlay-mic-heard"),
  ], { overlayEvents: [
    { type: "settings", px: 96, subtitles: "on", language: "zh-TW" },
    { type: "show", mode: "listening" },
    { type: "show", mode: "listening", line: "《告。未收到聲音。麥克風可能已靜音。》" },
    { type: "level", value: 0.5 },
    { type: "show", mode: "listening" },
    { type: "level", value: 0.5 },
  ] }), entry: "overlay.html", ready: "#emblem",
}, ...[["gold", "《告。一切正常。本月額度已使用 6%。》"], ["angry", "《否。未偵測到麥克風。請接上裝置，再到「設定 › 聽寫與快捷鍵 › 麥克風」選擇。》"]].map(([mood, line]) => ({
  ...scene(`overlay-emblem-${mood}`, `Raphael's emblem drawn as vectors, ${mood === "gold" ? "in its gold for a report" : "red while it refuses"}`, [
    { action: "advance-time", ms: 1500 }, check(`overlay-emblem-${mood}`),
  ], { emblem: true, overlayEvents: [
    { type: "settings", px: 194, subtitles: "on", language: "zh-TW" },
    { type: "notice", text: line },
  ] }), entry: "overlay.html", ready: ".subs.on .sub-line",
})), ...["transcribing", "cleaning"].map(stage => ({
  ...scene(`overlay-${stage}`, `Overlay ${stage} percentage caption`, [{ action: "advance-time", ms: 500 }, check("overlay-percentage")], {
    overlayEvents: [
      { type: "settings", px: 96, subtitles: "all", language: "zh-TW" },
      { type: "show", mode: "listening" },
      { type: "mode", mode: "thinking" },
      { type: "progress", stage, done: 1, total: 2, audio_seconds: 4 },
    ],
  }),
  entry: "overlay.html",
}))];
