import { scene, settings, click, wait, dropFile, check } from "./steps.mjs";

export default [
  scene("sidebar-update", "The sidebar shows only the blue download icon and the restart action, with the icon alone on the collapsed rail", [wait(".side .sidebar-update-btn"), check("sidebar-update")], {appUpdate:"ready"}),
  scene("settings-switch-neutral", "A switch that is on in the Settings dialog keeps the accent: a member's colour stays in the member's own places", [...settings("dictation"), click('[data-k="auto-learn"]'), wait('[data-k="auto-learn"][aria-checked="true"]'), check("switch-neutral")]),
  scene("attachment-limits", "The real composer keeps twenty files and refuses a twenty-first", [
    ...Array.from({length:20}, (_, i) => dropFile(".composer", `研究筆記-${i + 1}.txt`, {mime:"text/plain"})),
    wait('.cmp-chip:nth-child(20)'), dropFile(".composer", "超過數量.txt", {mime:"text/plain"}), check("app-attachment-count"), check("toast-clearance"),
  ]),
  scene("attachment-too-large", "Document and video refusals name their separate byte limits before any read", [
    dropFile(".composer", "大型研究資料.pdf", {mime:"application/pdf",size:250 * 1024 * 1024 + 1}),
    dropFile(".composer", "大型錄影.mp4", {mime:"video/mp4",size:1024 * 1024 * 1024 + 1}), check("app-attachment-size"), check("toast-clearance"),
  ]),
];
