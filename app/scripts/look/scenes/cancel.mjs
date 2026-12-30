import { scene, check, click, hover, key, member, room, wait } from "./steps.mjs";

const arm = [key("Escape"), check("cancel-armed")];
const roomTask = [room(1), wait('.au-room-pane .composer[data-task-state="running"] .cmp-stop')];
const recording = [click(".cmp-voice"), wait('.composer[data-recording="listening"]')];

export default [
  scene("esc-main-armed", "First Escape arms Stop and typing disarms it", [hover('.composer .cmp-stop'),...arm,key("a"),check("cancel-cleared"),key("Backspace"),...arm], {running:true}),
  scene("esc-member-armed", "The member reply uses the shared gesture", [member(1),hover('.composer .cmp-stop'),...arm], {running:true,runningMember:1}),
  scene("esc-recording-cancel", "One Escape immediately cancels recording without arming Stop", [...recording,key("Escape"),check("cancel-recording-result"),wait('.composer[data-task-state="idle"]')], {stopVoice:true}),
  scene("esc-room-armed", "Room Stop uses the same primary action and cancellation hint", [...roomTask,hover('.composer .cmp-stop'),...arm], {roomThinking:true}),
];
