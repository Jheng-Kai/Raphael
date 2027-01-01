FRAME_PRESENTATION = b"""
let desktopExpanded = false;
window.raphaelFoldsInput = () => desktopExpanded;
const tellSize = () => parent.postMessage({type:'raphael-desktop-size', pixels:innerWidth * devicePixelRatio}, '*');
addEventListener('resize', tellSize);
addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  parent.postMessage({type:'raphael-desktop-escape'}, '*');
});
addEventListener('message', event => {
  if (event.source !== parent) return;
  if (event.data?.type === 'raphael-desktop-expanded') desktopExpanded = event.data.expanded === true;
  if (event.data?.type === 'raphael-desktop-measure') tellSize();
});
"""
