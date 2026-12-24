import { t } from "./i18n";
import { toaster } from "./ui";

export async function decodedPicture(url: string, name: string): Promise<HTMLImageElement | null> {
  const image = document.createElement("img");
  image.src = url;
  try {
    await image.decode();
    if (image.naturalWidth && image.naturalHeight) return image;
  } catch { }
  toaster.info(t("agent.attachUnreadable", { p0: name }));
  return null;
}
