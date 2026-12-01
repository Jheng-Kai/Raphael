import * as api from "./api";
import { describeError } from "./format";
import { messageLinkUrl } from "./markdown-text";
import { toaster } from "./ui";

const LINK = '[data-act="open-url"]';

let installed = false;

export function installLinkOpener(): void {
  if (installed) return;
  installed = true;
  const press = (event: MouseEvent): void => {
    if (event.button !== (event.type === "auxclick" ? 1 : 0)) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLElement>(LINK) : null;
    if (!link || (link as HTMLButtonElement).disabled) return;
    event.preventDefault();
    event.stopPropagation();
    const url = messageLinkUrl(link.dataset.url ?? "");
    if (url) void api.openExternalUrl(url).catch(error => toaster.info(describeError(error)));
  };
  document.addEventListener("click", press, true);
  document.addEventListener("auxclick", press, true);
}
