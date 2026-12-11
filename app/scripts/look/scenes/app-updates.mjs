import { scene, settings, click, wait, scroll, dropFile, check } from "./steps.mjs";

const about = [...settings("about"), wait("[data-updates]"), scroll("[data-updates]")];
export default [
  scene("about-no-updater-key", "About offers the releases page when this build has no updater public key", [
    ...about, wait('[data-act="update-releases"]'), check("about-no-updater-key"),
    click('[data-act="update-releases"]'), check("about-release-page-opened"),
  ], {appUpdate:"not_configured"}),
  scene("update-found", "A signed release is named with an install action and no release notes", [...about, wait('[data-act="update-install"]'), check("app-update-found")], {appUpdate:"found"}),
  scene("update-ready", "A verified downloaded release waits for restart", [...about, check("app-update-ready")], {appUpdate:"ready"}),
  scene("sidebar-update", "The sidebar shows only the blue download icon and the restart action, with the icon alone on the collapsed rail", [wait(".side .sidebar-update-btn"), check("sidebar-update")], {appUpdate:"ready"}),
  scene("update-auto", "Background update checks can be enabled through the shared switch", [...about, click('[data-k="auto-update"]'), wait('[data-k="auto-update"][aria-checked="true"]'), check("app-update-auto")], {appUpdate:"found"}),
  scene("settings-switch-neutral", "A switch that is on in the Settings dialog keeps the accent: a member's colour stays in the member's own places", [...about, click('[data-k="auto-update"]'), wait('[data-k="auto-update"][aria-checked="true"]'), check("switch-neutral")], {appUpdate:"found"}),
  scene("attachment-limits", "The real composer keeps twenty files and refuses a twenty-first", [
    ...Array.from({length:20}, (_, i) => dropFile(".composer", `研究筆記-${i + 1}.txt`, {mime:"text/plain"})),
    wait('.cmp-chip:nth-child(20)'), dropFile(".composer", "超過數量.txt", {mime:"text/plain"}), check("app-attachment-count"), check("toast-clearance"),
  ]),
  scene("attachment-too-large", "Document and video refusals name their separate byte limits before any read", [
    dropFile(".composer", "大型研究資料.pdf", {mime:"application/pdf",size:250 * 1024 * 1024 + 1}),
    dropFile(".composer", "大型錄影.mp4", {mime:"video/mp4",size:1024 * 1024 * 1024 + 1}), check("app-attachment-size"), check("toast-clearance"),
  ]),
];
