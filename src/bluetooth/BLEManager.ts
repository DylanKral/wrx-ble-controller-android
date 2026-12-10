import type { BLEDevice, BLECharacteristic } from "./transport";
import {
  NOTIFICATION_SERVICE,
  WRITE_CHARACTERISTIC,
  WRITE_SERVICE,
} from "./commands";
import { writeCharacteristic } from "./connections";
export interface DeliveryHooks {
  dispatch?: (side: Side, at: number) => void;
  result?: (side: Side, error?: string) => void;
}
import {
  names,
  sides,
  type BLEState,
  type BluetoothProvider,
  type Side,
  type BluetoothFailureStage,
  type BluetoothFailureKind,
  type BluetoothDiscovery,
} from "./types";

export class BLEManager {
  private connections: Partial<
    Record<
      Side,
      { device: BLEDevice; char: BLECharacteristic }
    >
  > = {};
  private remembered: Partial<Record<Side, BLEDevice>> = {};
  private manualOff = { left: false, right: false };
  private listeners = new Set<() => void>();
  private disconnectListeners = new Set<(side: Side) => void>();
  private attached = new WeakSet<BLEDevice>();
  private reconnectTimers = new Map<Side, ReturnType<typeof setTimeout>>();
  private writing = new Set<Side>();
  private idleWaiters = new Map<Side, Set<() => void>>();
  private queue: Promise<unknown> = Promise.resolve();
  restoreEnabled = true;
  state: BLEState = {
    connected: { left: false, right: false },
    pending: { left: false, right: false },
    message: "Ready.",
    transport: "Not connected",
    revision: 0,
    diagnostics: null,
  };
  constructor(
    private provider: () => BluetoothProvider | undefined = () =>
      navigator.bluetooth,
    private visible = () => !document.hidden,
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.state;
  onDisconnect(listener: (side: Side) => void) {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }
  private update(message = this.state.message) {
    this.state = {
      ...this.state,
      connected: { left: this.isUp("left"), right: this.isUp("right") },
      pending: { ...this.state.pending },
      message,
      revision: this.state.revision + 1,
    };
    this.listeners.forEach((f) => f());
  }
  report(message: string) {
    this.update(message);
  }
  private diagnosticError(error: unknown) {
    const value = error as { code?: unknown; status?: unknown; statusCode?: unknown; failureKind?: unknown; discovery?: unknown };
    const code = [value?.statusCode, value?.status, value?.code].find((v) => typeof v === "number" || typeof v === "string");
    const raw = error instanceof Error ? error.message : String(error);
    // Keep the original wording useful while removing common private device identifiers.
    const message = raw.replace(/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/gi, "[device id]").replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[device id]");
    const failureKind = typeof value.failureKind === "string" ? value.failureKind as BluetoothFailureKind : undefined;
    const discovery = value.discovery as BluetoothDiscovery | undefined;
    return { message, statusCode: code === undefined ? undefined : String(code), failureKind, discovery };
  }
  private recordFailure(side: Side, stage: BluetoothFailureStage, error: unknown, started: number) {
    const detail = this.diagnosticError(error);
    this.state.diagnostics = { stage, ...detail, elapsedMs: Math.max(0, Math.round(performance.now() - started)), controller: names[side], timestamp: new Date().toISOString() };
    this.update(this.state.message);
    return detail;
  }
  isUp = (side: Side) =>
    Boolean(
      this.connections[side]?.device.gatt?.connected &&
        this.connections[side]?.char,
    );
  getCharacteristic(side: Side) {
    return this.isUp(side) ? this.connections[side]!.char : null;
  }
  isWriting(side: Side) {
    return this.writing.has(side);
  }
  private cancelRetry(side: Side) {
    clearTimeout(this.reconnectTimers.get(side));
    this.reconnectTimers.delete(side);
  }
  setRestoreEnabled(enabled: boolean) {
    this.restoreEnabled = enabled;
    if (!enabled) sides.forEach((s) => this.cancelRetry(s));
  }
  async linkDevice(side: Side, device: BLEDevice): Promise<boolean> {
    if (this.state.pending[side]) return false;
    if (this.isUp(side)) return true;
    if (!device.name?.startsWith("Dream-")) {
      this.report("Select a compatible Dream controller.");
      return false;
    }
    if (
      sides.some(
        (s) => s !== side && this.connections[s]?.device.id === device.id,
      )
    )
      return false;
    this.state.pending[side] = true;
    this.update();
    const started = performance.now();
    let stage: BluetoothFailureStage = "connect";
    try {
      if (!device.gatt) throw new Error("Device has no GATT server");
      const server = await device.gatt.connect();
      stage = "service discovery";
      const service = await server.getPrimaryService(WRITE_SERVICE);
      stage = "characteristic discovery";
      const char = await service.getCharacteristic(WRITE_CHARACTERISTIC);
      this.remembered[side] = device;
      this.provider()?.rememberDeviceSide?.(device.id, side);
      this.connections[side] = { device, char };
      if (!this.attached.has(device)) {
        device.addEventListener("gattserverdisconnected", () => {
          if (this.connections[side]?.device !== device) return;
          delete this.connections[side];
          this.report(`${names[side]} disconnected.`);
          this.disconnectListeners.forEach((f) => f(side));
          if (this.restoreEnabled && !this.manualOff[side] && this.visible())
            this.scheduleReconnect(side, 1, 1500);
        });
        this.attached.add(device);
      }
      this.report(`${names[side]} connected.`);
      return true;
    } catch (e) {
      if (device.gatt?.connected) device.gatt.disconnect();
      const detail = this.recordFailure(side, stage, e, started);
      this.report(`${names[side]} reconnect failed: ${detail.message}`);
      return false;
    } finally {
      this.state.pending[side] = false;
      this.update();
    }
  }
  private scheduleReconnect(side: Side, attempt: number, delay: number) {
    this.cancelRetry(side);
    this.reconnectTimers.set(
      side,
      setTimeout(() => void this.reconnect(side, attempt), delay),
    );
  }
  async reconnect(side: Side, attempt = 1): Promise<void> {
    if (
      !this.restoreEnabled ||
      this.manualOff[side] ||
      !this.visible() ||
      this.isUp(side) ||
      this.state.pending[side] ||
      !this.remembered[side]
    )
      return;
    if (await this.linkDevice(side, this.remembered[side]!)) return;
    // Keep each saved controller on its own bounded-backoff retry loop. One
    // light can fail discovery without preventing the other from reconnecting.
    this.scheduleReconnect(
      side,
      attempt + 1,
      Math.min(30000, 1500 * 2 ** Math.min(attempt, 5)),
    );
  }
  async restoreDevices(quiet = false): Promise<boolean> {
    const bt = this.provider();
    if (!bt?.getDevices) {
      if (!quiet)
        this.report(
          "Previously authorized device discovery unavailable. Use Connect.",
        );
      return false;
    }
    try {
      const devices = await bt.getDevices();
      let found = 0;
      for (const side of sides) {
        const device = devices.find((d) => d.restoreSide === side)
          ?? devices.find((d) => d.name === names[side]);
        if (!device) continue;
        this.remembered[side] = device;
        this.manualOff[side] = false;
        found++;
        if (!this.isUp(side)) {
          const connected = await this.linkDevice(side, device);
          if (!connected) this.scheduleReconnect(side, 1, 1500);
        }
      }
      if (!quiet)
        this.report(`Found ${found} previously authorized Dream controllers.`);
      return found > 0;
    } catch (e) {
      if (!quiet) this.report("Saved device lookup unavailable: " + String(e));
      return false;
    }
  }
  async connect(side: Side): Promise<void> {
    if (this.isUp(side)) {
      this.disconnect(side);
      return;
    }
    if (this.state.pending[side]) return;
    const bt = this.provider();
    if (!bt) {
      this.report(
        "Bluetooth unavailable. Use the Android app or a supported secure browser preview.",
      );
      return;
    }
    const started = performance.now();
    try {
      const device = await bt.requestDevice({
        filters: [{ namePrefix: "Dream" }],
        optionalServices: [WRITE_SERVICE, NOTIFICATION_SERVICE],
      });
      this.manualOff[side] = false;
      await this.linkDevice(side, device);
    } catch (e) {
      if (!(e instanceof Error && e.name === "NotFoundError")) {
        const detail = this.recordFailure(side, "scan", e, started);
        this.report("Connection error: " + detail.message);
      }
    }
  }
  disconnect(side: Side) {
    this.manualOff[side] = true;
    this.cancelRetry(side);
    const previous = this.connections[side];
    delete this.connections[side];
    previous?.device.gatt?.disconnect();
    this.report(`${names[side]} disconnected manually.`);
    this.disconnectListeners.forEach((f) => f(side));
  }
  // All views share per-controller write exclusion. Calibration deliberately skips pending writes.
  async writeSide(side: Side, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    if (this.writing.has(side)) throw new Error("write_skipped_pending");
    const ch = this.getCharacteristic(side);
    if (!ch) throw new Error("No connected target");
    this.writing.add(side);
    try {
      const transport = await writeCharacteristic(ch, bytes);
      this.state.transport = transport;
      this.update();
      return transport;
    } finally {
      this.writing.delete(side);
      this.idleWaiters.get(side)?.forEach((resolve) => resolve());
      this.idleWaiters.delete(side);
    }
  }
  send(
    bytes: Uint8Array<ArrayBuffer>,
    valid: () => boolean = () => true,
    hooks: DeliveryHooks = {},
  ): Promise<boolean> {
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        if (!valid()) return false;
        const active = sides.filter(this.isUp);
        if (!active.length) {
          this.report("No connected devices.");
          return false;
        }
        let timeout: ReturnType<typeof setTimeout> | undefined,
          expired = false;
        const writes = Promise.allSettled(
          active.map(async (side) => {
            // A normal control (especially Stop + Red) waits behind an in-flight calibration write.
            if (this.writing.has(side))
              await new Promise<void>((resolve) => {
                const waiters =
                  this.idleWaiters.get(side) ?? new Set<() => void>();
                waiters.add(resolve);
                this.idleWaiters.set(side, waiters);
              });
            if (expired || !valid())
              throw new Error("Cancelled queued command");
            try {
              if (!this.isUp(side))
                throw new Error("Disconnected before dispatch");
              hooks.dispatch?.(side, performance.now());
              const transport = await this.writeSide(side, bytes);
              if (!expired && valid()) hooks.result?.(side);
              return transport;
            } catch (error) {
              if (!expired && valid()) hooks.result?.(side, String(error));
              throw error;
            }
          }),
        ).then((results) => {
          const errors = results.flatMap((r, i) =>
            r.status === "rejected"
              ? [`${names[active[i]]}: ${String(r.reason)}`]
              : [],
          );
          if (errors.length && !expired && valid())
            this.report(errors.join(" | "));
          return errors.length === 0;
        });
        try {
          return await Promise.race([
            writes,
            new Promise<boolean>((resolve) => {
              timeout = setTimeout(() => {
                expired = true;
                if (valid()) {
                  active.forEach((side) => {
                    if (this.isWriting(side))
                      hooks.result?.(side, "Bluetooth write stalled beyond 6s");
                  });
                  this.report("Bluetooth write stalled beyond 6s.");
                }
                resolve(false);
              }, 6000);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      });
    this.queue = task;
    return task;
  }
  dispose() {
    sides.forEach((s) => this.cancelRetry(s));
  }
}
