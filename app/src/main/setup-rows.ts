import { t } from "./i18n";
import { type Choice, actionRow, btn, fieldHTML, meter, row, sel } from "./ui";

type RowOptions = { cls?: string; attrs?: string };

export function keyEntryRow(o: {
  desc: string;
  fieldWidth: number;
  inputId: string;
  hook: (name: string) => string;
  busy: boolean;
  invalid: boolean;
  canCancel: boolean;
  row?: RowOptions;
}): string {
  return row(
    t("common.apiKeyField"),
    o.desc,
    fieldHTML("sk-or-v1-…", "", { w: o.fieldWidth, get label() { return t("common.apiKeyField"); }, id: o.inputId, type: "password", invalid: o.invalid }) +
      actionRow({
        secondary: o.canCancel ? btn(t("common.cancel"), "", `${o.hook("key-cancel")}${o.busy ? " disabled" : ""}`) : "",
        primary: { label: o.busy ? t("common.checking") : t("common.paste"), attrs: `${o.hook("key-paste")}${o.busy ? " disabled" : ""}` },
      }),
    o.row,
  );
}

export function limitRow(o: { text: string; fieldWidth: number; id: string; invalid: boolean; disabled?: boolean }): string {
  return row(
    t("common.monthlyLimit"),
    t("common.monthlyLimitDesc"),
    fieldHTML("", o.text, { w: o.fieldWidth, pre: "US$", get label() { return t("common.monthlyLimit"); }, num: true, id: o.id, invalid: o.invalid, disabled: o.disabled }),
  );
}

export function micRow(o: {
  choices: Choice[];
  current: string;
  selAttrs: string;
  meter: { place: "before" } | { place: "after"; segments: number };
  row?: RowOptions;
}): string {
  const dropdown = sel(o.choices, o.current, t("common.microphone"), o.selAttrs);
  const ctl = o.meter.place === "before" ? meter() + dropdown : `<span class="mic-ctl">${dropdown}${meter(o.meter.segments)}</span>`;
  return row(t("common.microphone"), "", ctl, o.row);
}
