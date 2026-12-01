import type { DeviceSettings } from "./types";

export function fixedDevicePatch(device: DeviceSettings): Partial<DeviceSettings> | null {
  const patch: Partial<DeviceSettings> = {};
  if (device.emblem_size !== 120) patch.emblem_size = 120;
  if (device.subtitles !== "on") patch.subtitles = "on";
  if (!device.autostart) patch.autostart = true;
  return Object.keys(patch).length ? patch : null;
}
