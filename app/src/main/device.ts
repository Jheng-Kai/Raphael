import type { DeviceSettings } from "./types";

export interface DeviceSource {
  get(): Promise<DeviceSettings>;
  set(patch: Partial<DeviceSettings>): Promise<DeviceSettings>;
  removeComputerApp(exe: string): Promise<DeviceSettings>;
}

export class DeviceState {
  private current: DeviceSettings;
  private changes = 0;

  constructor(
    initial: DeviceSettings,
    private readonly source: DeviceSource,
    private readonly changed: () => void,
  ) {
    this.current = initial;
  }

  get(): DeviceSettings {
    return this.current;
  }

  async refresh(): Promise<DeviceSettings> {
    const mine = ++this.changes;
    const fresh = await this.source.get();
    if (mine === this.changes) {
      this.current = fresh;
      this.changed();
    }
    return this.current;
  }

  set(patch: Partial<DeviceSettings>): Promise<DeviceSettings> {
    return this.write(() => this.source.set(patch));
  }

  removeComputerApp(exe: string): Promise<DeviceSettings> {
    return this.write(() => this.source.removeComputerApp(exe));
  }

  private async write(change: () => Promise<DeviceSettings>): Promise<DeviceSettings> {
    this.changes++;
    try {
      this.current = await change();
    } catch (err) {
      this.current = await this.source.get().catch(() => this.current);
      throw err;
    } finally {
      this.changes++;
      this.changed();
    }
    return this.current;
  }
}
