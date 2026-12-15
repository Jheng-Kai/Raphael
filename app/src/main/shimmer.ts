export const SWEEP_MS = 2400;

function alignToClock(mask: HTMLElement): void {
  for (const animation of mask.getAnimations?.({ subtree: true }) ?? []) {
    const delay = Number(animation.effect?.getTiming().delay ?? 0);
    if (animation.startTime !== -delay) animation.startTime = -delay;
  }
}

export function mountShimmers(root: HTMLElement): void {
  for (const span of [...(root.matches('.shimmer') ? [root] : []), ...root.querySelectorAll<HTMLElement>('.shimmer')]) {
    let copy = span.querySelector<HTMLElement>(':scope > .shimmer-mask > .shimmer-band > .shimmer-copy');
    if (!copy) {
      span.querySelector(':scope > .shimmer-mask')?.remove();
      const mask = document.createElement('span');
      mask.className = 'shimmer-mask';
      mask.setAttribute('aria-hidden', 'true');
      mask.style.setProperty('--shimmer-at', `${-(performance.now() % SWEEP_MS)}ms`);
      mask.innerHTML = '<span class="shimmer-band"><span class="shimmer-copy"></span></span>';
      mask.addEventListener('animationstart', () => alignToClock(mask));
      span.append(mask);
      alignToClock(mask);
      copy = mask.querySelector<HTMLElement>('.shimmer-copy')!;
    }
    const words = span.textContent ?? '';
    if (copy.dataset.words !== words) copy.dataset.words = words;
  }
}
