import { scene, click, hover, wait, waitCall, member, page, settings, scroll, check, type, key, rightClick, waitGone } from "./steps.mjs";
const computer = (state = "running") => ({ running:"fresh", runningMember:1, desktop:{ state:"running", ready:true, control:"member", works:[
  {id:"private-computer-task",request_id:state === "waiting_control" ? "private-takeover-request" : "",turn_id:2,state,tool:"get_desktop_state",reason:state === "waiting_control" ? "sign_in" : ""},
]} });
const entry = [member(1), {action:"open-details"}, wait('.desktop-panel:not([hidden])'), wait('.desktop-panel[data-desktop-state="member"]'), wait('.desktop-screen iframe:not([hidden])')];
const hostTabs = {running:"fresh", runningMember:1, hostTabs:"many", desktop:{transport:"host", target:"chrome-tab",
  state:"running", ready:true, control:"member", works:[{id:"chrome-tab",turn_id:2,transport:"host",state:"running",tool:"browser_open",reason:""}]}};
const hostEntry = [member(1), wait('.desktop-screen[data-host-browser] iframe:not([hidden])')];
const hostExpand = [...hostEntry, click('[data-desktop="enlarge"]'), wait('.desktop-panel[data-expanded] .host-browser-toolbar:not([hidden])')];
const take = [...entry, click('[data-desktop="enlarge"]'), click('[data-desktop="take"]'), wait('.desktop-panel[data-interactive="true"][data-control-latency-ms]')];
const previewOnly = [{action:'desktop-preview-input'}, check('desktop-owner-small')];
const ownerShrink = input => [wait('.desktop-panel[data-expanded][data-interactive="true"]'),
  input, wait('.desktop-panel:not([data-expanded])[data-desktop-state="member"]'), check('desktop-owner-shrunk')];
const hostAddress = 'https://videos.example.invalid/library/saved';
const navigateHost = [type('.host-browser-address', hostAddress), key('Enter'), {action:'desktop-wait-address', value:hostAddress}, check('desktop-host-toolbar-navigation')];
const teachComputer = () => ({desktop:{state:'running',ready:true,control:'member'}});
const teaching = [member(1),{action:'open-details'},wait('.desktop-screen iframe:not([hidden])'),click('[data-desktop="enlarge"]'),click('[data-desktop="take"]'),wait('.desktop-panel[data-interactive="true"]'),click('[data-desktop="menu"]'),click('#app-popover [data-pick="teach"]'),wait('.desktop-recording:not([hidden])')];
const draft = [...teaching,click('[data-desktop="teach"]'),wait('.desktop-review #mp-skill-text')];
const menu = [click('[data-desktop="menu"]'),wait('#app-popover [data-pick="send-file"]')];
const boot = (state, desktopHour = 9, extra = {}) => ({desktopHour, desktop:{state,ready:false,control:'member',...extra}});
// A booting computer says nothing: the scene waits for the panel's own state in data, not for words.
const bootEntry = (state = 'starting') => [member(1), {action:'open-details'}, wait(`.desktop-panel:not([hidden])[data-desktop-state="${state}"]`)];
// R-COMP-CHOICE-01: the member's settings open from the panel gear.
const settingsChoice = [click('.mb-det [data-det="gear"]'), wait('.ms-pane:not([hidden]) [data-computer-choice]')];
// Leaving the settings brings the panel back on Details: the Computer tab is chosen again.
const backToTab = [click('.ms-pane [data-ms="back"]'), click('.mb-tabs [data-tab="computer"]'), wait('.desktop-panel:not([hidden])')];
const computerMenu = '.ms-pane [data-computer-choice][data-location-ready]:not(:disabled)';
const openComputerMenu = [wait(computerMenu), click(computerMenu)];
const sshEditor = [...openComputerMenu, click('.menu [data-action="0"]'), wait('#computer-ssh-alias')];
const hostHealth = [member(1),{action:'open-details'},...settingsChoice,...sshEditor,type('#computer-ssh-alias','studio-mini'),key('Tab'),click('[data-act="computer-host-check"]'),wait('[data-computer-host-health]'),check('desktop-host-health')];
const ownPicture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 673"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#bfe3ff"/><stop offset="1" stop-color="#1c5fa8"/></linearGradient></defs><rect width="1200" height="673" fill="url(#g)"/><circle cx="570" cy="230" r="90" fill="#fff"/></svg>')}`;
export default [
  scene('computer-maintenance-menu', 'Right-clicking the row under the screen offers maintenance in escalation order', [...entry,rightClick('.desktop-state-row'),wait('.menu [data-action="5"]'),check('computer-maintenance-menu')], {...computer(), desktop:{...computer().desktop,host:'',target:'synthetic-member',mode:'per-bot',idle_minutes:15}}),
  ...[['restart',1],['update',2],['repair',3]].map(([action,index]) => scene(`computer-maintenance-${action}`, 'One explicit owner action maintains only the captured member computer', [...entry,click('[data-computer-menu]'),click(`.menu [data-action="${index}"]`),wait('.desktop-screen iframe:not([hidden])'),check(`computer-maintenance-${action}`)], {...computer(),desktop:{...computer().desktop,host:'',target:'synthetic-member',mode:'per-bot',idle_minutes:15}})),
  scene('computer-maintenance-reset', 'Reset waits behind the shared confirmation card', [...entry,click('[data-computer-menu]'),click('.menu [data-action="4"]'),wait('.mb-confirm [data-dlg="reset"]'),check('computer-maintenance-reset')], {...computer(),desktop:{...computer().desktop,host:'',target:'synthetic-member',mode:'shared',idle_minutes:15}}),
  scene('computer-maintenance-reset-done', 'Only explicit confirmation sends reset for the captured computer', [...entry,click('[data-computer-menu]'),click('.menu [data-action="4"]'),click('.mb-confirm [data-dlg="reset"]'),wait('.desktop-screen iframe:not([hidden])'),check('computer-maintenance-reset-done')], {...computer(),desktop:{...computer().desktop,host:'',target:'synthetic-member',mode:'per-bot',idle_minutes:15}}),
  scene('computer-sleep-menu', 'The existing dropdown offers 5, 15, 60 minutes and never', [...entry,click('[data-computer-menu]'),click('.menu [data-action="5"]'),wait('.menu [data-value="0"]'),check('computer-sleep-menu')], {...computer(),desktop:{...computer().desktop,host:'',target:'synthetic-member',mode:'per-bot',idle_minutes:15}}),
  ...['sleeping','waking','updating','repairing'].map(phase => scene(`computer-state-${phase}`, 'The panel header and screen say nothing of the state; it stays in data and the wallpaper is bare', [member(1),{action:'open-details'},wait(`.mb-det .desktop-panel:not([hidden])[data-desktop-state="${phase === 'sleeping' ? 'stopped' : 'preparing'}"]`),check(`computer-state-${phase}`)], {desktop:{state:phase === 'sleeping' ? 'stopped' : 'preparing',ready:false,control:'member',host:'',target:'synthetic-member',mode:'per-bot',idle_minutes:15,...phase === 'sleeping' ? {} : {lifecycle:phase}}})),
  scene('computer-low-disk', 'The member names the largest folders once and asks before any deletion', [member(1),wait('.chat-message[data-reply="true"]'),check('computer-low-disk')], {...computer(),lowDisk:true}),
  // R-COMP-WAKE-01: the computer wakes when a member's own tool needs it, and then the conversation says who and why, once, in a
  // normal line (no toast, no card); the panel's Details tab says nothing about it, the computer lives in its own tab.
  scene('computer-wake-line', 'A member that wakes the sleeping computer leaves one line naming itself and why', [member(1),wait('[data-computer-woke]'),check('computer-wake-line')], {...computer(),wokeLine:true}),
  scene('desktop-host-health', 'The remote check explains the problem without starting anything', hostHealth, {desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('desktop-host-repair', 'Scroll to the manual repair and copy its exact command', [...hostHealth,scroll('[data-computer-host-repair]'),click('[data-computer-host-repair] [data-act="copy-code"]'),wait('[data-computer-host-repair] [aria-label="已複製"]'),check('desktop-host-repair')], {desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('member-delete-ask-computer', 'A member with a computer on a host is asked about as any other: its name, one sentence, Cancel and Delete, and nothing about the computer', [member(1),click('[data-member-more="1"]'),click('[data-pick="delete"]'),wait('.mb-dialog.mb-confirm'),check('member-delete-ask'),check('delete-confirmation')], {...computer(),computerHost:'studio-mini'}),
  // R-COMP-SWITCH-01: member 1's computer is open, the owner
  // goes to another page and comes back through member 2 in the sidebar; the Computer tab streams member 2's seat, never member 1's.
  scene('computer-member-switch', "Another member opened from the sidebar shows its own seat's screen and nothing of the previous member's", [...entry,wait('.desktop-screen iframe[src*="seat=1"]:not([hidden])'),check('computer-member-switch-before'),page('automations'),wait('.au-page:not([hidden])'),member(2),wait('.page-agent:not([hidden])'),{action:'open-details'},wait('.desktop-panel:not([hidden])[data-desktop-state="member"]'),wait('.desktop-screen iframe[src*="seat=2"]:not([hidden])'),check('computer-member-switch')],{...computer(),seatMarks:true}),
  scene('desktop-watch', 'The preview opens the whole window to watch while the member keeps control', [...entry,click('[data-desktop="enlarge"]'),wait(':root[data-desktop-watch]'),check('desktop-watch')], computer()),
  scene('desktop-watch-collapse', 'Esc returns to the conversation without reconnecting or taking control', [...entry,check('desktop-stream'),click('[data-desktop="enlarge"]'),key('Escape'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),check('desktop-watch-collapse')], computer()),
  scene('desktop-own-wallpaper', "The owner's picture fills the panel with nothing written over it", [...bootEntry(),wait('.desktop-wallpaper[data-own]'),check('desktop-own-wallpaper')], {...boot('starting'),ownWallpaper:ownPicture}),
  scene('desktop-own-wallpaper-card', 'A conversation handoff shows the same picture of the owner', [member(1),wait('[data-card-desktop-screen] .desktop-wallpaper[data-own]'),check('desktop-own-wallpaper')], {...computer('waiting_control'),...boot('preparing',17,{works:computer('waiting_control').desktop.works}),ownWallpaper:ownPicture}),
  // R-UI-92: the first hour of day and the first hour of night.
  ...[['day',6],['night',18]].map(([period,hour]) => scene(`desktop-wallpaper-${period}`, 'The default picture of the hour fills the unchanged screen at a fixed local hour', [...bootEntry(),check('desktop-boot'),check(`desktop-period-${period}`)], boot('starting',hour))),
  scene('desktop-boot-inline', 'A conversation handoff shares the boot wallpaper and, like the panel, says nothing over it', [member(1),wait('[data-card-desktop-screen] .desktop-placeholder'),check('desktop-boot-inline')], {...computer('waiting_control'),...boot('preparing',17,{works:computer('waiting_control').desktop.works})}),
  scene('desktop-boot-card', 'A tool computer card shares the same bare boot screen', [member(1),wait('[data-card-screen] .desktop-placeholder'),check('desktop-boot-inline')], {computerCard:'signin',...boot('preparing',20)}),
  // R-COMP-UPDATE-01: the computer made again on a newer image says so in one line under the bare screen.
  scene('desktop-updating', 'An update of the computer says so in one line under the screen, with how long it may take', [...bootEntry('building'),wait('.desktop-panel[data-desktop-update] .desktop-caption:not([hidden])'),check('desktop-updating')], boot('building',12,{update:true})),
  scene('desktop-boot-connect', 'Readiness keeps the screen geometry and fades the stream only without reduced motion', [...bootEntry('preparing'),{action:'desktop-boot-connect'},check('desktop-frame')], boot('preparing',12)),
  scene('desktop-boot-raphael', "Raphael's computer starts with the wallpaper alone, no face or words", [{action:'open-details'},wait('.desktop-panel:not([hidden])[data-desktop-state="preparing"]'),check('desktop-boot'),check('desktop-boot-raphael')], {...boot('preparing',12),avatar:null}),
  scene('computer-status-active','The shared computer running adds nothing to a member that is not using it, and the header has no computer button',[member(1),wait('.mb-chat .conversation-trigger'),check('level-status-active')],teachComputer()),
  scene('computer-status-member','A member whose slime is at the computer says so in its name, to a screen reader and on hover, with no dot',[member(1),wait('.mb-chat .conversation-trigger'),{action:'main-event',event:{type:'MemberActivity',member_id:1,state:'computer',label:'操作電腦'}},check('level-status-member')],teachComputer()),
  scene('computer-status-idle','An idle computer adds nothing to the name',[member(1),wait('.page-agent:has(.desktop-panel[data-desktop-state="stopped"]) .mb-chat .conversation-trigger'),check('level-status-idle')],{desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('panel-screen-routines','The preview, routines and conversations share one landing view',[...entry,{action:'desktop-refresh-still'},check('level-panel'),check('composer-row-fits')],computer()),
  scene('panel-off','The sleeping screen keeps its wallpaper and proportions, and the whole screen wakes it',[member(1),{action:'open-details'},wait('.desktop-panel[data-desktop-state="stopped"]'),{action:'desktop-refresh-still'},check('level-off'),check('composer-row-fits')],{desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('desktop-return-stopped','Returning through the calendar restores the unchanged sleeping screen',[member(1),{action:'open-details'},wait('.desktop-panel[data-desktop-state="stopped"]'),check('level-off'),page('automations'),wait('.au-page:not([hidden])'),member(1),wait('.page-agent:not([hidden])'),{action:'open-details'},wait('.desktop-panel:not([hidden])[data-desktop-state="stopped"]'),check('level-off')],{desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('desktop-start','Starting the computer preserves the panel and screen width',[member(1),{action:'open-details'},wait('.desktop-panel[data-desktop-state="stopped"]'),check('level-start-before'),click('[data-desktop="enlarge"][data-asleep]'),wait('.desktop-screen iframe:not([hidden])'),check('level-start-after')],{desktopStarts:true,desktop:{state:'stopped',ready:false,control:'member'}}),
  scene('panel-no-computer','Without a computer the panel retains its empty state, and the choice stays a row of the settings',[member(1),{action:'open-details'},wait('.mb-det .desktop-panel:not([hidden])'),check('level-no-computer'),check('composer-row-fits')],{desktop:{state:'missing',ready:false,control:'member',granted:false}}),
  scene('panel-gear','The gear opens the member settings page where the conversation is, and the panel folds away until it is left',[...entry,click('.mb-det [data-det="gear"]'),wait('.ms-pane:not([hidden]) .ms-name'),check('level-gear')],computer()),
  scene('panel-routine-row','A routine opens to read, its switch on its row',[...entry,click('.mb-tabs [data-tab="details"]'),click('.mb-rt'),wait('.rv-dialog'),check('level-routine')],computer()),
  scene('panel-raphael','Raphael shares the landing layout',[{action:'open-details'},wait('.desktop-panel[data-desktop-state="member"]'),wait('.desktop-screen iframe:not([hidden])'),check('level-panel'),check('composer-row-fits')],teachComputer()),
  scene('takeover-bar','The existing stream fills the window under one thin handback bar',[...take,check('level-takeover'),check('level-strip')],computer()),
  scene('takeover-menu','Files and teaching use the existing shared menu',[...take,...menu,check('level-menu')],computer()),
  scene('takeover-handback','Stop hands the computer back and the larger view keeps watching; a fresh takeover works on the same stream, and folding back returns to the conversation',[...take,click('[data-desktop="return"]'),wait('.desktop-panel[data-expanded] .desktop-mode-label[data-mode="watching"]'),wait('[data-desktop="take"]:not([hidden]):not(:disabled)'),check('level-handback'),click('[data-desktop="take"]:not(:disabled)'),wait('.desktop-panel[data-interactive="true"]'),check('level-reopen'),click('[data-desktop="return"]'),wait('.desktop-panel[data-expanded] .desktop-mode-label[data-mode="watching"]'),click('[data-desktop="collapse"]'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),check('level-handback-second')],computer()),
  scene('desktop-teach-recording','Owner demonstration records only the member computer with a visible privacy line',[...teaching,check('teach-recording')],teachComputer()),
  scene('desktop-teach-draft','Back and the shared menu preserve the same unsaved skill document',[...draft,type('#mp-skill-text','## Inputs\nSample input\n## Procedure\nUnsaved sample procedure\n## Verification\nCheck the result'),click('[data-desktop="back"]'),click('[data-desktop="menu"]'),click('#app-popover [data-pick="teach"]'),wait('.desktop-review:not([hidden]) #mp-skill-text'),check('teach-draft')],teachComputer()),
  scene('desktop-teach-saved','Explicit save offers a new input in the same conversation',[...draft,click('[data-res="skill-save"]'),wait('.desktop-try:not([hidden])'),type('[data-teach-input]','第二季報告'),check('teach-saved')],teachComputer()),
  scene('desktop-teach-try','The saved skill and fresh input enter the existing conversation',[...draft,click('[data-res="skill-save"]'),wait('.desktop-try:not([hidden])'),type('[data-teach-input]','第二季報告'),click('[data-desktop="try-teach"]'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),check('teach-try')],teachComputer()),
  scene('desktop-teach-failed','A failed demonstration keeps its review and discard beside a quiet screen',[...teaching,click('[data-desktop="teach"]'),wait('[data-desktop="discard-teach"]:not([hidden]):not(:disabled)'),check('teach-failed')],{...teachComputer(),teachFails:true}),
  scene('desktop-teach-discard','One press discards the owner recording and returns control',[...teaching,click('[data-desktop="discard-teach"]'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),check('teach-discard')],teachComputer()),
  scene('desktop-teach-shared','A shared computer visibly explains the separate member computer requirement',[member(1),{action:'open-details'},wait('.desktop-screen iframe:not([hidden])'),click('[data-desktop="enlarge"]'),click('[data-desktop="take"]'),wait('.desktop-teach-missing:not([hidden])'),check('teach-shared')],{desktop:{state:'running',ready:true,control:'member',teach_available:false}}),
  scene("desktop-host-local", "The computer menu shows Docker's current local location", [member(1),{action:'open-details'},...settingsChoice,...openComputerMenu,wait('.menu [data-value="docker-local"]'),check('host-settings-local')], {desktop:{state:'stopped',ready:false,control:'member'}}),
  scene("desktop-host-remote", "Select another computer and persist its SSH config alias", [member(1),{action:'open-details'},...settingsChoice,...sshEditor,type('#computer-ssh-alias','studio-mini'),key('Enter'),wait('[data-computer-choice][title*="studio-mini"]'),check("host-settings-layout"),check("host-settings-remote")], {desktop:{state:'stopped',ready:false,control:'member'}}),
  scene("desktop-host-invalid", "Invalid SSH aliases stay in the popover with an inline error", [member(1),{action:'open-details'},...settingsChoice,...sshEditor,type('#computer-ssh-alias','-oBad'),key('Enter'),wait('#computer-ssh-alias[aria-invalid="true"]'),check("host-settings-layout"),check("host-settings-invalid")], {desktop:{state:'stopped',ready:false,control:'member'}}),
  scene("desktop-host-error", "A remote host failure is described without implying a new host check", [member(1),{action:'open-details'},...settingsChoice,...sshEditor,wait('.computer-location-popover [role="alert"]'),check('host-settings-layout'),check('host-settings-error')], {computerHost:'studio-mini',desktop:{state:'unavailable',ready:false,control:'member',error:'ssh_unavailable'}}),
  scene("desktop-collapse", "Close the preview while leaving the conversation in place", [...entry,{action:'close-details'},check("host-panel-collapsed")],computer()),
  scene("desktop-panel", "One live computer in the existing member side panel with only a system event in chat", [...entry,check("computer-panel"),check("desktop-frame")],computer()),
  scene("desktop-host-panel", "The owner takes this computer's Chrome from the Computer tab at any time, as on the virtual machine",
    [...hostExpand, click('[data-desktop="take"]'),wait('.desktop-panel[data-expanded][data-interactive="true"] iframe[src*="transport=host"]'),check("desktop-host-frame")],
    {running:"fresh",runningMember:1,desktop:{transport:"host",target:"chrome-tab",state:"running",ready:true,control:"member",
      works:[{id:"chrome-tab",turn_id:2,transport:"host",state:"running",tool:"browser_open",reason:""}]}}),
  scene("desktop-host-owner-panel", "The Computer panel edits Chrome's address while its page is view-only",
    [...hostEntry, ...previewOnly, ...navigateHost, check("desktop-host-tabs-watch"), check("desktop-host-frame")], hostTabs),
  scene("desktop-host-owner-shrink", "Folding Chrome hands back the page and keeps its editable toolbar",
    [...hostExpand, click('[data-desktop="take"]'), ...ownerShrink(click('[data-desktop="collapse"]')), ...navigateHost, check("desktop-host-tabs-watch"), check("desktop-host-frame")], hostTabs),
  scene("desktop-host-tabs-panel", "The owner selects and closes a tab while watching without taking control",
    [...hostEntry, click('[data-browser-action="select"][data-browser-tab="agenda"]'),
      wait('[data-browser-tab="agenda"][aria-pressed="true"]'), check("desktop-host-tabs-many"),
      click('[data-browser-action="close"][data-browser-tab="agenda"]'), waitGone('[data-browser-tab="agenda"]'),
      check("desktop-host-frame"), check("desktop-host-tabs-watch")], hostTabs),
  scene("desktop-host-tabs-expanded", "The larger watching view keeps the crowded tab strip inside the frame",
    [...hostExpand, check("desktop-host-frame"), check("desktop-host-tabs-watch"), check("desktop-host-tabs-many")], hostTabs),
  scene("desktop-host-tabs-control", "The address and Chrome actions are also available during takeover",
    [...hostExpand, click('[data-desktop="take"]'), wait('.host-browser-address:not([hidden])'),
      type('.host-browser-address', 'https://videos.example.invalid/library/saved'), key('Enter'),
      check("desktop-host-frame"), check("desktop-host-tabs-control")], hostTabs),
  scene("desktop-host-dialog-watch", "A page's dialog, which a headless Chrome never draws, shows over the watched page and asks to take control first",
    [...hostEntry, wait('.host-browser-dialog:not([hidden])'), check("desktop-host-dialog-watch")], {...hostTabs, hostDialog:"prompt"}),
  scene("desktop-host-dialog-control", "The owner holding Chrome types the page dialog's answer over the page",
    [...hostExpand, click('[data-desktop="take"]'),
      wait('.desktop-panel[data-interactive="true"] .host-browser-dialog [data-dialog-answer="accept"]:not(:disabled)'),
      type('.host-browser-dialog-answer', '482913'), check("desktop-host-dialog-control")], {...hostTabs, hostDialog:"prompt"}),
  scene("desktop-host-dialog-long", "A long page dialog shows both its ends over the watched page and says how much is left out between them",
    [...hostEntry, wait('.host-browser-dialog:not([hidden])'), check("desktop-host-dialog-long")], {...hostTabs, hostDialog:"confirm"}),
  scene("desktop-host-auth-control", "The owner holding Chrome types the user name and password the site's own sign-in prompt asks for",
    [...hostExpand, click('[data-desktop="take"]'),
      wait('.desktop-panel[data-interactive="true"] .host-browser-dialog [data-dialog-answer="accept"]:not(:disabled)'),
      type('.host-browser-dialog-answer[data-field="username"]', 'staff'), type('.host-browser-dialog-answer[data-field="password"]', 's3cret'),
      check("desktop-host-auth-control")], {...hostTabs, hostAuth:true}),
  scene("desktop-host-chooser-watch", "A page's file chooser, which Chrome hands over, shows over the watched page and asks to take control first",
    [...hostEntry, wait('.host-browser-dialog:not([hidden])'), check("desktop-host-chooser-watch")], {...hostTabs, hostChooser:"multiple"}),
  scene("desktop-computer-choice", "Save the member's computer from its settings without starting the virtual machine",
    [...entry, ...settingsChoice, check("desktop-computer-choice-host"), check("computer-choice-row"), click("[data-computer-choice]"), click('.menu [data-value="docker"]'),
      waitCall('agent.computer_choice'), ...backToTab, wait('.desktop-panel[data-desktop-state="stopped"]'), check("desktop-computer-choice")],
    {computerChoice: true, desktop:{transport:"host",state:"running",ready:true,control:"member"}}),
  scene("desktop-computer-choice-missing", "Missing Docker appears under the screen only for the virtual machine and offers one text action",
    [...entry, ...settingsChoice, check("desktop-computer-choice-host"), click("[data-computer-choice]"), click('.menu [data-value="docker"]'),
      ...backToTab, wait("[data-docker-help]"), hover("[data-docker-help]"), check("desktop-computer-choice-missing")],
    {computerChoice: true, dockerMissing: true, desktop:{transport:"host",state:"running",ready:true,control:"member"}}),
  scene("desktop-computer-choice-docker", "The single computer dropdown of the settings includes Docker's local and SSH locations, and the machine's maintenance stays under its screen",
    [...entry, check("computer-panel-layout:maintenance"), ...settingsChoice, ...openComputerMenu, wait('.menu [data-value="docker-remote"][aria-checked="true"]'), check("desktop-computer-choice-docker")],
    {computerHost:"studio-mini", desktop:{transport:"docker",host:"studio-mini",state:"running",ready:true,control:"member"}}),
  scene("computer-choice-row-raphael", "Raphael keeps its computer choice below its screen",
    [{action:'open-details'}, wait('.desktop-panel:not([hidden]) [data-computer-choice]'), check("computer-panel-layout:raphael"),
      click('.desktop-panel [data-computer-choice]'), wait('.menu [data-value="docker"]')], {computerChoice: true, desktop:{transport:"host",state:"running",ready:true,control:"member"}}),
  // R-PANEL-03: the screen stands in one place, centred in the room the tab has, for this computer's Chrome (its tabs and address
  // bar grow upward, over the room above the screen) and for the virtual machine.
  scene("computer-canvas-place", "The screen is centred in the Computer tab for this computer's Chrome and for the virtual machine, in the same place",
    [...hostEntry, wait('.host-browser-toolbar:not([hidden])'), check("computer-canvas-place:host"), ...settingsChoice, click(".ms-pane [data-computer-choice]"), click('.menu [data-value="docker"]'),
      ...backToTab, wait('.desktop-panel[data-desktop-state="stopped"]'), check("computer-canvas-place:docker")],
    {...hostTabs, computerChoice: true}),
  ...["installed", "missing", "this-pc"].map(docker => scene(`desktop-computer-suggestion-${docker}`,
    docker === "this-pc" ? "A member on the virtual machine explains what needs this computer and offers one action to switch back"
      : "The member explains why a task needs a virtual machine and offers one owner action",
    [member(1), wait(".computer-suggestion-card"), hover(".computer-suggestion-action"), check(`computer-suggestion-${docker}`)],
    {computerSuggestion: docker})),
  scene("desktop-takeover", "A private sign-in need opens the side panel with its request above the live screen", [member(1),wait('[data-card-desktop-screen] iframe:not([hidden])'),check("computer-takeover")],computer("waiting_control")),
  scene("desktop-takeover-owner", "The card's 接手 opens the same stream large under the owner's hands, never through chat", [member(1),wait('[data-card-desktop-screen] iframe:not([hidden])'),click('[data-card-desktop=take].pri'),wait('.desktop-panel[data-expanded][data-interactive="true"] .desktop-screen iframe'),{action:'desktop-owner-typing'},check("computer-takeover-owner"),check("desktop-frame"),check("computer-foot-layout")],computer("waiting_control")),
  scene("desktop-takeover-done", "One explicit done in the larger view's pill returns the current request once", [member(1),wait('[data-card-desktop-screen] iframe:not([hidden])'),click('[data-card-desktop=take].pri'),wait('.desktop-panel[data-expanded][data-interactive="true"]'),click('[data-desktop="return"]'),waitGone('.computer-card'),check("computer-takeover-done")],computer("waiting_control")),
  scene('desktop-watch-owner', 'Enlarging an owner-held screen does not acquire or release control', [member(1),{action:'open-details'},wait('.desktop-panel'),click('[data-desktop="enlarge"]'),check('desktop-watch')], {desktop:{state:'running',ready:true,control:'owner'}}),
  scene('desktop-watch-retake', 'After a take-over the screen never confirmed and the core kept the lease, the pill watches and still offers Take control', [...entry, click('[data-desktop="enlarge"]'), click('[data-desktop="take"]'), wait('.desktop-panel[data-desktop-state="owner"]', 12000), wait('[data-desktop="take"]:not([hidden]):not(:disabled)'), check('desktop-watch-retake'), check('computer-foot-layout')], {...computer(), desktopUnconfirmed:true, releaseFails:true}),
  // The first member's (the chief of staff's) Docker computer, with a recording the core recovered from its home long after the window that made it: the pill watches and still offers Take control.
  scene('desktop-watch-leftover-recording', "The chief of staff's computer carries a recording left from an earlier session: the larger view watches and still offers Take control", [member(0), {action:'open-details'}, wait('.desktop-panel:not([hidden])'), wait('.desktop-screen iframe:not([hidden])'), click('[data-desktop="enlarge"]'), wait(':root[data-desktop-watch]'), wait('[data-desktop="take"]:not([hidden]):not(:disabled)'), check('desktop-watch'), check('computer-foot-layout')],
    {desktop:{transport:'docker', state:'running', ready:true, control:'member', teach_available:true, teaching:{id:'left-over', state:'interrupted', text:'', conversation_id:1}}}),
  scene("desktop-entry", "The monitor opens the landing preview in a working conversation",[...entry,check("computer-panel")],computer()),
  scene("desktop-viewer", "Open the existing stream large without a new dialog or session", [...entry,click('[data-desktop="enlarge"]'),wait('.desktop-panel[data-expanded]'),{action:"settle-motion"},check("desktop-viewer"),check("desktop-frame")],computer()),
  scene("desktop-viewer-night", "The larger view at night streams the computer with its dark default picture", [...entry,click('[data-desktop="enlarge"]'),wait('.desktop-panel[data-expanded]'),{action:"settle-motion"},check("desktop-viewer"),check("desktop-frame")],{...computer(),desktopHour:22}),
  scene("desktop-owner", "Take control acquires the lease without a reconnect", [...take,check("desktop-owner"),check("desktop-frame")],computer()),
  scene("desktop-owner-panel", "The small VM panel never takes page input or shows a control pill",
    [...entry, ...previewOnly, check("desktop-frame")], computer()),
  scene("desktop-owner-shrink", "Folding the held VM hands back input and keeps its takeover request pending",
    [member(1), wait('[data-card-desktop-screen] iframe:not([hidden])'), click('[data-card-desktop="take"].pri'),
      ...ownerShrink(key("Escape")), check("desktop-owner-request-pending"), check("desktop-frame")], computer("waiting_control")),
  scene("desktop-wallpaper-before-frame", "A connected VM keeps its wallpaper until the first framebuffer is painted",
    [member(1), {action:"open-details"}, wait('.desktop-panel[data-desktop-state="member"]'),
      wait('.desktop-screen .desktop-wallpaper[src]:not([hidden])'), check('desktop-wallpaper-before-frame')],
    {...computer(), desktopHour:9, desktopAwaitPaint:true}),
  scene("desktop-send-file-menu", "The held computer's ⋯ offers 傳送檔案到電腦 beside teaching, each with its own icon", [...take,click('[data-desktop="menu"]'),wait('#app-popover [data-pick="send-file"]'),check("desktop-send-file-menu")],computer()),
  scene("desktop-file-dropped", "A file dropped on the screen while watching goes into the team folder and one quiet line says where", [...entry,{action:'desktop-drop-file'},wait('.desktop-panel .desktop-notice[role="status"]:not([hidden])'),check("desktop-file-dropped")],computer()),
  scene("desktop-handback", "Stop hands the computer back, the view keeps watching, and folding back restores the conversation", [...take,click('[data-desktop="return"]'),wait('.desktop-panel[data-expanded] .desktop-mode-label[data-mode="watching"]'),click('[data-desktop="collapse"]'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),check("desktop-handback")],computer()),
  // R-COMP-RELEASE-01: ending control is not ending watching.
  scene('computer-release-keeps-watching', 'Stop in the larger view hands the computer back and the view stays open on the same live stream: the pill says Watching and Take control is offered again', [...take,click('[data-desktop="return"]'),wait('.desktop-panel[data-expanded] .desktop-mode-label[data-mode="watching"]'),wait('[data-desktop="take"]:not([hidden]):not(:disabled)'),check('release-keeps-watching')],computer()),
  // R-COMP-PREVIEW-01: a running computer's preview is its screen, never a black frame with only Open.
  scene('computer-preview-running', 'After a handback that leaves the panel open (a discarded demonstration), the Computer tab streams the running computer again instead of a black frame with only Open', [...teaching,click('[data-desktop="discard-teach"]'),wait('.page-agent:not(:has(.desktop-panel[data-expanded])) .composer'),{action:'open-computer'},wait('.desktop-screen iframe:not([hidden])'),check('preview-running')],teachComputer()),
  ...["stopped","unavailable","starting","building","preparing"].map(state=>scene(`desktop-${state}`, "Desktop preparation and contextual retry in the existing side panel", [member(1),{action:'open-details'},wait(`.desktop-panel[data-desktop-state="${state}"]`),check("desktop-offline"),...['starting','building','preparing'].includes(state) ? [check('desktop-boot'),{action:'desktop-refresh-still'}] : []], {desktopHour:9,desktop:{state,ready:false,control:"member",...(state === "building" ? {progress:"#3 [2/4] Installing desktop tools 37%"} : {}),...(state === "unavailable" ? {error:"docker_start_timeout"} : {})}})),
  scene("desktop-quiet-vm", "A lost virtual machine viewer keeps its wallpaper and the idle label",
    [...bootEntry("unavailable"), check("computer-panel-quiet")],
    {desktopHour:9,desktop:{transport:"docker",target:"synthetic-member",state:"unavailable",ready:false,control:"member",error:"viewer_unreachable"}}),
  scene("desktop-absent", "Docker absent keeps the computer entry as a bare wallpaper that a press tries again", [member(1),{action:'open-details'},wait('.desktop-panel:not([hidden])[data-desktop-state="unavailable"]'),check("desktop-absent")]),
  scene("desktop-install", "Absent Docker draws no download button; the bare screen is the press", [member(1),{action:"open-details"},wait('.desktop-panel:not([hidden])[data-desktop-state="unavailable"]'),check("desktop-install")]),
].map(item => ({...item, steps:item.steps.flatMap(step => step.action === 'open-details' ? [step,click('.mb-tabs [data-tab="computer"]')] : [step])})).map(item => { if (['computer-state-sleeping', 'desktop-absent'].includes(item.name)) item.steps.push(check('panel-state-layout')); return item; }).map(item => ['desktop-panel', 'computer-maintenance-menu', 'computer-state-sleeping'].includes(item.name)
  ? {...item, steps:[...item.steps, check('computer-panel-layout')]} : item).map(item => ['desktop-teach-recording', 'desktop-teach-failed', 'desktop-teach-saved', 'desktop-teach-shared', 'desktop-watch', 'desktop-viewer', 'desktop-owner', 'takeover-bar'].includes(item.name)
  ? {...item, steps:[...item.steps, check('computer-foot-layout')]} : item);
