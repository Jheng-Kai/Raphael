import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scene, member, click, wait, check, key, hover, sideButton, navKey, computerLibraryAnchor } from './steps.mjs';

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, '../fixture.json'), 'utf8'));
/** The fixture's members with member `id` as the slime `avatar` (a yellow or a white-ish one, for the colour on its switches). */
const withSlime = (id, avatar) => fixture.members.map(item => item.id === id ? {...item, avatar} : item);
const details = [member(1), {action:'open-details'}, wait('.mb-det[data-details-tab="details"] .mb-panel-routines')];
// Nothing is written over an offline computer, so scenes wait for the state the panel keeps in data.
const computer = (phase = 'unavailable') => [...details, ...computerLibraryAnchor, click('#member-tab-computer'), wait(`.desktop-panel:not([hidden])[data-desktop-state="${phase}"]`)];
const state = (value, extra = {}) => ({desktop:{state:value,ready:value==='running',control:'member',host:'',target:'synthetic-member',...extra}});
const computerTab = '#member-tab-computer', detailsTab = '#member-tab-details';
const livePreview = '.mb-det[data-details-tab="computer"] .desktop-screen iframe:not([hidden])';
export default [
  scene('nav-side-panel', 'Back closes the opened Computer panel and Forward restores its tab', [
    ...details, click('.mb-det [data-det="close"]'), wait('.conversation-trigger[aria-expanded="false"]'),
    { action: 'open-details' }, click('.mb-tabs [data-tab="computer"]'), wait('.mb-det[data-details-tab="computer"]'),
    sideButton('back'), wait('.conversation-trigger[aria-expanded="false"]'), check('nav-conversation-1'),
    sideButton('forward'), wait('.conversation-trigger[aria-expanded="true"]'), wait('.mb-det[data-details-tab="computer"]:not([hidden])'),
  ]),
  scene('member-panel-details', 'Details opens first with the routines and no list of past work', [...details,wait('.mb-rts .mb-rt'),check('member-panel-details')]),
  scene('member-panel-details-empty', 'Details keeps one-line empty sections', [...details,check('member-panel-details-empty')], {routineEmpty:true}),
  // The computer lives in the third tab only, for every member, Raphael included:
  // whatever the computer's state, Details carries no row, heading or screen for it.
  ...[
    ['running', state('running')], ['asleep', state('stopped')], ['docker-stopped', state('unavailable', {error:'docker_stopped'})],
  ].map(([kind, fixture]) => scene(`member-panel-details-no-computer-${kind}`, 'Details carries no computer, whatever state it is in: the third tab holds it', [...details, wait('.mb-rts .mb-rt'), check(`member-panel-details-no-computer-${kind}`)], fixture)),
  scene('member-panel-details-no-computer-raphael', 'Raphael\'s Details carries no computer either: routines and its chat platforms, and no list of conversations', [{action:'open-details'}, wait('.mb-det[data-details-tab="details"] .mb-panel-routines'), check('member-panel-details-no-computer-raphael')], state('running')),
  scene('member-panel-library', 'Arrow navigation reaches Library: the four chips always, groups by recency, each one card of one-line rows; everything the member delivered, no links', [...details,click('.mb-tabs [data-tab="details"]'),key('ArrowRight'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),wait('.lib-thumb img[src]'),check('member-panel-library')], {memberPanelFiles:true}),
  ...[['pages', '頁面'], ['media', '媒體'], ['files', '檔案']].map(([chip, word]) => scene(`member-panel-library-${chip}`, `The ${word} chip narrows the Library to its kind, in the same cards`, [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),wait('.lib-thumb img[src]'),click(`[data-lib-filter="${chip}"]`),wait(`[data-lib-filter="${chip}"][aria-pressed="true"]`),check(`member-panel-library-${chip}`)], {memberPanelFiles:true})),
  // A member whose deliverables are all one kind still has the four chips; the chip of a kind it has not
  // delivered opens to one quiet line.
  // The core's own Library (R-PANEL-10): a video the member attached at the end of its background work is under 媒體; a colleague's hand-off is not.
  scene('member-panel-library-background-video', 'A video the member handed over from its background work is in the Library\'s 媒體 chip, as the core lists it', [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),click('[data-lib-filter="media"]'),wait('[data-lib-filter="media"][aria-pressed="true"]'),check('member-panel-library-background-video')], {memberPanelFiles:'core',coreFixtures:true}),
  scene('member-panel-library-single','A Library of one kind alone still shows 全部 / 頁面 / 媒體 / 檔案, with that kind\'s cards under 全部', [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),wait('.lib-thumb img[src]'),check('member-panel-library-single')], {memberPanelFiles:'single'}),
  scene('member-panel-library-single-pages', 'The 頁面 chip of a Library with no pages is one quiet line in the cards\' place', [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),click('[data-lib-filter="pages"]'),wait('[data-lib-filter="pages"][aria-pressed="true"]'),wait('.lib-filters + .mp-empty'),check('member-panel-library-single-pages')], {memberPanelFiles:'single'}),
  scene('member-panel-library-long', 'A long Library (the core\'s bound of 100) is every kind in cards that scroll inside the panel, with no Show more', [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),check('member-panel-library-long')], {memberPanelFiles:'long'}),
  // Raphael's own panel keeps the Library and the Computer tab as every member's: the third tab is where its computer is.
  scene('member-panel-library-raphael', 'Raphael\'s Library is the same cards of one-line rows', [{action:'open-details'},wait('.mb-det[data-details-tab="details"] .mb-panel-routines'),click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] [data-panel-file]'),wait('.lib-thumb img[src]'),check('member-panel-library')], {memberPanelFiles:true}),
  scene('member-panel-computer-live-raphael', 'Raphael\'s Computer tab shows the live stream, the one place its computer is', [{action:'open-details'},...computerLibraryAnchor,click('#member-tab-computer'),wait('.desktop-screen iframe:not([hidden])'),check('member-panel-computer-live')], state('running')),
  scene('member-panel-library-open', 'A delivered file opens with the computer\'s own program, and a picture opens large', [...details,click('.mb-tabs [data-tab="library"]'),wait('.lib-thumb img[src]'),click('[data-panel-file="delivered-file:bundle"]'),click('.lib-row:has(.lib-thumb)'),wait('.media-lightbox'),check('member-panel-library-open')], {memberPanelFiles:true}),
  scene('member-panel-library-empty', 'Library keeps its empty sentence and arrow keys reach Computer and return', [...details,click('.mb-tabs [data-tab="library"]'),wait('.mb-det[data-details-tab="library"] .mp-empty'),check('member-panel-library-empty'),key('ArrowRight'),wait('.mb-det[data-details-tab="computer"]'),key('ArrowLeft'),wait('.mb-det[data-details-tab="library"]'),check('member-panel-library-empty')]),
  scene('member-panel-computer-live', 'The Computer tab of the panel shows the existing live stream', [member(1),{action:'open-details'},...computerLibraryAnchor,click('#member-tab-computer'),wait('.desktop-screen iframe:not([hidden])'),check('member-panel-computer-live')], state('running')),
  ...['host', 'docker'].map(transport => scene(`member-panel-computer-return-${transport}`, 'Click, keyboard and Forward return to the live computer within a second', [
    ...details, ...computerLibraryAnchor, click(computerTab), wait(livePreview),
    click(detailsTab), check('computer-tab-left'), click(computerTab), wait(livePreview, 1000), check('member-panel-computer-return-live'),
    key('Home'), check('computer-tab-left'), key('End'), wait(livePreview, 1000), check('member-panel-computer-return-live'),
    navKey('back'), check('computer-tab-left'), navKey('forward'), wait(livePreview, 1000), check('member-panel-computer-return-live'),
    check(transport === 'host' ? 'desktop-host-frame' : 'desktop-frame'), check('computer-panel-layout'),
  ], {...state('running', {transport}), desktopCloseDelay: 1500})),
  ...[
    ['asleep',state('stopped'),'stopped'], ['starting',state('starting',{transport:'docker'}),'starting'], ['waking',state('preparing',{transport:'docker',lifecycle:'waking'}),'preparing'], ['updating',state('building',{transport:'docker',lifecycle:'updating'}),'building'], ['repairing',state('preparing',{transport:'docker',lifecycle:'repairing'}),'preparing'],
    ['docker-stopped',state('unavailable',{error:'docker_stopped'}),'unavailable'], ['docker-missing',state('absent',{error:'docker_missing'}),'unavailable'],
    ['remote', {...state('unavailable',{error:'remote_unavailable',host:'studio-mini'}),computerHost:'studio-mini'},'unavailable'], ['image-missing',state('missing',{image:false}),'stopped'],
  ].map(([name, fixture, phase]) => scene(`member-panel-computer-${name}`, 'The offline wallpaper starts at the Library filter row', [
    ...computer(phase), check(['asleep','starting','waking','updating','repairing','image-missing'].includes(name) ? 'member-panel-computer-state' : `member-panel-computer-${name}`),
    check('panel-state-layout'), check('computer-panel-layout'),
  ], fixture)),
  scene('member-panel-docker-start', 'Only an owner press on the screen starts this PC and the ready result stays contextual', [...computer('unavailable'),click('[data-desktop="enlarge"]'),wait('.desktop-notice:not([hidden])'),check('member-panel-docker-start')], state('unavailable',{error:'docker_stopped'})),
  scene('member-panel-location-hover', 'The computer dropdown of the settings names its SSH location with no frame or fill, even under the pointer', [...computer('unavailable'),click('.mb-det [data-det="gear"]'),wait('.ms-pane:not([hidden]) [data-computer-choice][title*="mac-mini"]'),hover('.ms-pane [data-computer-choice]'),check('member-panel-location-hover')], {...state('unavailable',{error:'remote_unavailable',host:'mac-mini'}),computerHost:'mac-mini'}),
  scene('member-panel-remote-location', 'An unavailable virtual machine still opens its SSH editor from the computer dropdown', [...computer('unavailable'),click('.mb-det [data-det="gear"]'),wait('.ms-pane:not([hidden]) [data-computer-choice][data-location-ready]'),click('.ms-pane [data-computer-choice]'),click('.menu [data-action="0"]'),wait('.computer-location-popover'),check('member-panel-remote-location')], state('unavailable',{error:'docker_stopped'})),
  // A member's colour is on its switches too: a routine that is on in the member's panel, the panel of a yellow
  // and of a white-ish slime (a knob that still shows), and Raphael's own in its blue.
  scene('member-switch', 'In the member\'s panel a routine that is on has a switch in the member\'s colour, and the off ones are as they were', [...details, wait('.mb-routine-row .tg[aria-checked="true"]'), check('member-switch')]),
  scene('member-switch-yellow', 'A yellow slime\'s switch keeps a knob that shows', [...details, wait('.mb-routine-row .tg[aria-checked="true"]'), check('member-switch-light')], {members: withSlime(1, 'slime:wings-yellow')}),
  scene('member-switch-white', 'A white-ish slime\'s switch keeps a knob that shows', [...details, wait('.mb-routine-row .tg[aria-checked="true"]'), check('member-switch-light')], {members: withSlime(1, 'slime:bowtie-pearl')}),
  // R-LINK-01: a routine read from the member's panel shows the address in its instructions as a link, which opens in the browser and leaves the routine open.
  scene('urls-member-routine', 'From the member panel, the address in the instructions of a routine is a link that opens in the browser', [...details, wait('.mb-det [data-det="routine-open"]'), click('.mb-det [data-det="routine-open"]'), wait('.rv-dialog .rv-prompt .message-link'), click('.rv-dialog .rv-prompt .message-link'), check('urls-are-links')],
    {routines: [{id: 2, member_id: 1, title: '每週專案週報', prompt: fixture.linkSample.prompt, schedule: {kind: 'weekly', days: [1], time: '08:00'}, enabled: true, last_run: 1792803600000, next_run: 1792890000000}]}),
  scene('member-switch-raphael', 'Raphael\'s own panel wears Raphael\'s blue on a routine that is on', [{action:'open-details'}, wait('.mb-routine-row .tg[aria-checked="true"]'), check('member-switch')]),
];
