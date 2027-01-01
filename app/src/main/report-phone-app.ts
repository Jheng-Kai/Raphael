import { t } from "./report-phone-i18n";

let owner = "";

export function setPhoneOwner(name: string | undefined): void {
  owner = name?.trim() ?? "";
}

export const ownerName = (): string => owner || t("chat.you");
export const backendMessage = (message: string): string => message;
export const reportOpen = async (): Promise<never> => { throw new Error("unavailable"); };
export const reportSave = reportOpen;
export const openExternalUrl = reportOpen;
