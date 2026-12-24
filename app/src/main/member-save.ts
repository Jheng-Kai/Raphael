export function holdForSave(root: HTMLElement): () => void {
  const buttons = root instanceof HTMLButtonElement ? [root] :
    [...root.querySelectorAll<HTMLButtonElement>("button:not(:disabled, [data-card-disclosure], [data-tpl-more])")];
  const fields = [...root.querySelectorAll<HTMLInputElement>("input:not(:disabled, [readonly])")];
  for (const button of buttons) button.disabled = true;
  for (const field of fields) field.readOnly = true;
  return () => {
    for (const button of buttons) button.disabled = false;
    for (const field of fields) field.readOnly = false;
  };
}

export function revealInvalid(field: HTMLElement): void {
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center", inline: "nearest" });
}
