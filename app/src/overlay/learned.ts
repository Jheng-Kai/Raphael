import { isUiLocale, setLocale, t } from "../main/i18n";

export interface LearnedNotice {
  revision: number;
  words: string[];
  can_undo: boolean;
  language: string;
  theme?: string;
}
export type LearnedEvent = ({ type: "show" } & LearnedNotice) | { type: "dismiss"; revision: number };
export interface LearnedActions {
  layout(revision: number, width: number, height: number): Promise<unknown>;
  /** The pill is drawn on a visible window: the shell starts its five seconds now. */
  painted(revision: number): Promise<unknown>;
  finish(revision: number): Promise<unknown>;
}

/** Resolves once the page is visible, then after two animation frames: what was asked to be drawn has been drawn. */
function painted(isStale: () => boolean): Promise<boolean> {
  const visible = new Promise<void>(resolve => {
    if (document.visibilityState === "visible") return resolve();
    const onChange = () => {
      if (document.visibilityState !== "visible" && !isStale()) return;
      document.removeEventListener("visibilitychange", onChange);
      resolve();
    };
    document.addEventListener("visibilitychange", onChange);
  });
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  return visible.then(frame).then(frame).then(() => !isStale());
}

/** The native window times the notice and observes hover even over click-through text. */
export function learnedPill(root: HTMLElement, actions: LearnedActions) {
  const text = root.querySelector<HTMLElement>(".learned-text")!;
  const undo = root.querySelector<HTMLButtonElement>(".learned-undo")!;
  let current: LearnedNotice | undefined;
  let revision = 0;
  let leaving: ReturnType<typeof setTimeout> | undefined;

  undo.addEventListener("click", () => {
    if (!current || undo.disabled) return;
    const notice = current;
    undo.disabled = true;
    void actions.finish(notice.revision).catch(error => {
      if (current === notice) undo.disabled = false;
      console.warn("learned Undo failed", error);
    });
  });

  return {
    show(notice: LearnedNotice): boolean {
      if (notice.revision <= revision || !notice.words.length) return false;
      revision = notice.revision;
      clearTimeout(leaving);
      current = notice;
      root.hidden = false;
      root.classList.remove("is-leaving");
      const language = isUiLocale(notice.language) ? notice.language : "zh-TW";
      setLocale(language);
      if (notice.theme === "light" || notice.theme === "dark") document.documentElement.dataset.theme = notice.theme;
      root.querySelector<HTMLImageElement>("img")!.src = `/brand/app-emblem-${document.documentElement.dataset.theme === "dark" ? "dark" : "light"}-64.webp`;
      text.textContent = t("dictionary.learned", { p0: notice.words.join(["zh-TW", "zh-CN", "ja"].includes(language) ? "、" : ", ") });
      undo.textContent = t("dictionary.undo");
      undo.disabled = !notice.can_undo;
      void Promise.resolve(document.fonts?.ready).then(() => {
        if (current !== notice) return;
        const bounds = root.getBoundingClientRect();
        return actions.layout(notice.revision, Math.ceil(bounds.width), Math.ceil(bounds.height)).then(() => painted(() => current !== notice));
      }).then(seen => {
        // The shell times the notice from this report; a notice dismissed or replaced meanwhile reports nothing.
        if (seen && current === notice) return actions.painted(notice.revision);
      }).catch(error => console.warn("learned pill could not be placed", error));
      return true;
    },

    dismiss(endingRevision: number): void {
      if (current?.revision !== endingRevision) return;
      current = undefined;
      undo.disabled = true;
      root.classList.add("is-leaving");
      leaving = setTimeout(() => { root.hidden = true; }, 180);
    },
  };
}
