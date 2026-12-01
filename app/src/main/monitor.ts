export class MonitorSwitch {
  private on = false;
  private calls: Promise<unknown> = Promise.resolve();

  constructor(private readonly call: (on: boolean) => Promise<unknown>) {}

  set(want: boolean): void {
    if (want === this.on) return;
    this.on = want;
    this.calls = this.calls
      .then(() => this.call(want))
      .catch(() => {
        if (want) this.on = false;
      });
  }
}
