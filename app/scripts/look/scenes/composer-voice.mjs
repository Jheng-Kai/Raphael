import { scene, click, wait, check, member, paste, type } from "./steps.mjs";

const listening = click(".cmp-voice");
const recording = '.composer[data-task-state="recording"]';
const spoken = [wait('.tn[data-id="90"]')];

export default [
  scene("empty-conversation-recording", "Speaking into an empty conversation keeps the empty thread and the docked composer steady", [listening, wait(recording)], { turns: [] }),
  scene("empty-conversation-hearing", "What was said into an empty conversation waits where its message will land", [listening, wait(recording), click(".cmp-voice"), wait('[data-key="hearing"]'), check("thread-clear-of-fade")], { ownerVoice: "pending", turns: [] }),
  scene("composer-voice-recording", "The voice row keeps the send button in place and offers Stop for a draft",
    [check("composer-voice-idle"), listening, wait(recording), check("composer-voice-recording")]),
  scene("composer-voice-sent", "Sending the recording brings back the microphone beside Stop",
    [...spoken, check("composer-voice-idle"), listening, wait(recording), check("composer-voice-recording"), click(".cmp-voice"), wait('.composer[data-task-state="ack"]'), check("composer-voice-sent")], { ownerVoice: "pending" }),
  ...[["spoken", spoken], ["member", [member(1)]]].map(([name, open]) => scene(`composer-voice-attachment-${name}`, "A picture and words in the composer go out with the recording in one press",
    [...open, paste(".composer .cmp-input", { image: "clipboard.png" }), wait(".composer .cmp-chip img.cmp-thumb"), check("composer-pair"), type(".composer .cmp-input", "Look at this picture"), check("composer-pair"), listening, wait(recording),
      click(".cmp-voice"), wait('.composer[data-task-state="ack"]'), check("composer-voice-attachment")], { ownerVoice: "pending" })),
];
