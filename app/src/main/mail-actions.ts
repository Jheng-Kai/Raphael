import * as api from "./api";
import { cardAttempt, cardFailureReason, holdCard } from "./card";
import { t } from "./i18n";
import { mailDirty, readMail } from "./mail-card";
import { type Choice, openMenu } from "./ui";

export interface MailActions {
  save(id: string): Promise<boolean>;
  destroy(): void;
}

export function mountMailActions(thread: HTMLElement, fail: (error: unknown) => void, notice: (words: string) => void): MailActions {
  const queues = new Map<string, Promise<unknown>>();
  const latest = new Map<string, { digest: string; version: number; fields: ReturnType<typeof readMail> }>();
  const cardOf = (id: string): HTMLElement | undefined =>
    [...thread.querySelectorAll<HTMLElement>("[data-mail-card]")].find((card) => card.dataset.mailCard === id);

  function savedAfter(card: HTMLElement) {
    const known = latest.get(card.dataset.mailCard ?? "");
    return known && known.version > Number(card.dataset.version ?? 0) ? known : undefined;
  }

  const digestOf = (card: HTMLElement): string => savedAfter(card)?.digest ?? card.dataset.digest ?? "";

  function changed(card: HTMLElement): boolean {
    const saved = savedAfter(card)?.fields, shown = readMail(card);
    return saved ? (Object.keys(shown) as (keyof typeof shown)[]).some(field => shown[field] !== saved[field]) : mailDirty(card);
  }

  function inOrder<T>(id: string, job: () => Promise<T>): Promise<T> {
    const next = (queues.get(id) ?? Promise.resolve()).then(job, job);
    queues.set(id, next.catch(() => undefined));
    return next;
  }

  function save(id: string): Promise<boolean> {
    return inOrder(id, async () => {
      const card = cardOf(id);
      if (!card) return false;
      if (!changed(card)) return true;
      const base = digestOf(card), failed = cardAttempt(thread, card, () => { void save(id); });
      try {
        const result = await api.mailSave(id, base, readMail(card));
        if (!result.draft) return false;
        const { digest, version, to, cc, subject, body, from } = result.draft;
        latest.set(id, { digest, version, fields: { to, cc, subject, body, via: from.key } });
        return result.saved || result.draft.digest === base;
      } catch (error) {
        if (!failed(cardFailureReason(error))) fail(error);
        return false;
      }
    });
  }

  const buttonsOf = (card: Element | null): HTMLButtonElement[] => [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])];

  async function send(button: HTMLElement): Promise<void> {
    const id = button.closest<HTMLElement>("[data-mail-card]")?.dataset.mailCard ?? "";
    const card = cardOf(id);
    if (!card) return;
    const buttons = buttonsOf(card), failed = cardAttempt(thread, button), answered = holdCard(thread, button);
    for (const each of buttons) each.disabled = true;
    try {
      if (!(await save(id))) {
        notice(t("mail.updated"));
        return;
      }
      const current = cardOf(id);
      if (!current) return;
      if (current.dataset.mailState === "failed" && (latest.get(id)?.version ?? 0) <= Number(current.dataset.version)) await api.mailSend(id, digestOf(current), Number(current.dataset.version));
      else await api.mailSend(id, digestOf(current));
    } catch (error) {
      if (!failed(cardFailureReason(error))) fail(error);
    } finally {
      for (const each of buttons) if (each.isConnected) each.disabled = false;
      answered();
    }
  }

  async function callOn(button: HTMLElement, root: "card" | "offer", call: (id: string) => Promise<unknown>): Promise<void> {
    const node = button.closest<HTMLElement>(root === "card" ? "[data-mail-card]" : "[data-mail-offer]");
    const id = (root === "card" ? node?.dataset.mailCard : node?.dataset.mailOffer) ?? "";
    if (!node || !id) return;
    const buttons = buttonsOf(node), failed = cardAttempt(thread, button), answered = holdCard(thread, button);
    for (const each of buttons) each.disabled = true;
    try {
      await call(id);
    } catch (error) {
      if (!failed(cardFailureReason(error))) fail(error);
      for (const each of buttons) if (each.isConnected) each.disabled = false;
    } finally {
      answered();
    }
  }

  function chooseSender(button: HTMLElement): void {
    const card = button.closest<HTMLElement>("[data-mail-card]");
    if (!card) return;
    let senders: { key: string; name: string }[] = [];
    try {
      senders = JSON.parse(card.dataset.senders ?? "[]");
    } catch {
      return;
    }
    const choices: Choice[] = senders.map((sender) => ({ value: sender.key, label: sender.name }));
    openMenu(button, choices, button.dataset.via ?? "", (value) => {
      const picked = senders.find((sender) => sender.key === value);
      if (!picked || value === button.dataset.via) return;
      button.dataset.via = value;
      const shown = button.querySelector("span");
      if (shown) shown.textContent = picked.name;
      void save(card.dataset.mailCard ?? "");
    });
  }

  const onClick = (event: Event): void => {
    const act = (event.target as Element).closest<HTMLElement>("[data-act^='mail-']");
    if (!act || (act as HTMLButtonElement).disabled) return;
    switch (act.dataset.act) {
      case "mail-send": void send(act); break;
      case "mail-discard": void callOn(act, "card", api.mailDiscard); break;
      case "mail-from": chooseSender(act); break;
      case "mail-handover-yes": void callOn(act, "offer", (id) => api.mailHandover(id, "yes")); break;
      case "mail-handover-no": void callOn(act, "offer", (id) => api.mailHandover(id, "no")); break;
    }
  };
  const onChange = (event: Event): void => {
    const field = (event.target as Element).closest<HTMLElement>("[data-mail-field]");
    const id = field?.closest<HTMLElement>("[data-mail-card]")?.dataset.mailCard;
    if (field && id) void save(id);
  };
  thread.addEventListener("click", onClick);
  thread.addEventListener("change", onChange);
  return {
    save,
    destroy() {
      thread.removeEventListener("click", onClick);
      thread.removeEventListener("change", onChange);
    },
  };
}
