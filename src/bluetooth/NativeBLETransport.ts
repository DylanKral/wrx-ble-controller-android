import { BleClient, type BleClientInterface } from '@capacitor-community/bluetooth-le';
import type { BLEDevice, BLETransport, BLECharacteristic } from './transport';
import { WRITE_SERVICE, WRITE_CHARACTERISTIC } from './commands';
import { names, type BluetoothDiscovery, type BluetoothFailureKind, type Side } from './types';

const normalizeUuid = (uuid: string) => {
  const value = uuid.trim().toLowerCase().replace(/[{}]/g, '');
  if (/^[0-9a-f]{4}$/.test(value)) return `0000${value}-0000-1000-8000-00805f9b34fb`;
  if (/^[0-9a-f]{8}$/.test(value)) return `${value}-0000-1000-8000-00805f9b34fb`;
  return value;
};

type NativeService = Awaited<ReturnType<BleClientInterface['getServices']>>[number];
const discoveryDetails = (services: NativeService[], source: BluetoothDiscovery['source']): BluetoothDiscovery => ({
  source,
  services: services.map(service => normalizeUuid(service.uuid)),
  characteristics: services.flatMap(service => service.characteristics.map(characteristic => ({
    uuid: normalizeUuid(characteristic.uuid),
    properties: Object.entries(characteristic.properties ?? {}).filter(([, enabled]) => Boolean(enabled)).map(([name]) => name).sort(),
  }))),
});

class NativeDiscoveryError extends Error {
  constructor(
    public readonly failureKind: BluetoothFailureKind,
    public readonly discovery: BluetoothDiscovery,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'NativeDiscoveryError';
  }
}

const STORAGE_KEY = 'wrx-android-ble-devices-v1';
type SavedDevice = { deviceId: string; name: string; side?: Side };
type DeviceStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Native scan picker + GATT adapter. BLEManager retains ownership of retries
 * and serialized/cancellable command delivery; this class owns native handles. */
export class NativeBLETransport implements BLETransport {
  private initialized?: Promise<void>;
  private devices = new Map<string, BLEDevice>();
  private choosing = false;
  constructor(
    private client: BleClientInterface = BleClient,
    private storage: DeviceStorage = localStorage,
    private report: (message: string) => void = () => {},
  ) {}
  private async ready() {
    this.initialized ??= this.client.initialize({ androidNeverForLocation: true })
      .catch(error => { this.initialized = undefined; throw error; });
    await this.initialized;
    if (!await this.client.isEnabled()) await this.client.requestEnable();
  }
  private saved(): SavedDevice[] {
    try {
      const value: unknown = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? '[]');
      return Array.isArray(value) ? value.filter((d): d is SavedDevice =>
        !!d && typeof d.deviceId === 'string' && d.deviceId.length > 0 &&
        typeof d.name === 'string' && d.name.startsWith('Dream-')) : [];
    } catch { return []; }
  }
  private remember(device: SavedDevice) {
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify([
        ...this.saved().filter(d => d.name !== device.name && d.deviceId !== device.deviceId), device,
      ]));
    } catch { this.report('Connected, but device identity could not be saved.'); }
  }
  async requestDevice(_options: RequestDeviceOptions): Promise<BLEDevice> {
    if (this.choosing) throw new Error('Finish the current Bluetooth device selection first.');
    this.choosing = true;
    try {
      await this.ready();
      // The plugin owns scan start/stop and presents an Android selection dialog.
      // Do not filter by service: Dream advertisements may omit their service UUID.
      const device = await this.client.requestDevice({ namePrefix: 'Dream' });
      if (!device.name || !device.name.startsWith('Dream-'))
        throw new Error('Select a compatible Dream controller.');
      return this.wrap({ deviceId: device.deviceId, name: device.name });
    } finally { this.choosing = false; }
  }
  async getDevices(): Promise<BLEDevice[]> {
    // Reading saved IDs never prompts for permissions on a fresh simulation install.
    return this.saved().map(device => this.wrap(device));
  }
  private wrap(info: SavedDevice): BLEDevice {
    const existing = this.devices.get(info.deviceId);
    if (existing) return existing;
    const events = new EventTarget();
    let connected = false;
    let generation = 0;
    let disconnecting: Promise<void> = Promise.resolve();
    const lost = () => {
      const wasConnected = connected;
      connected = false;
      if (wasConnected) events.dispatchEvent(new Event('gattserverdisconnected'));
    };
    const gatt = {
      get connected() { return connected; },
      connect: async () => {
        await disconnecting;
        await this.ready();
        const session = ++generation;
        let dropped = false;
        try {
          await this.client.connect(info.deviceId, () => {
            if (session !== generation) return;
            dropped = true;
            lost();
          }, { timeout: 10000 });
          let services: NativeService[];
          let source: BluetoothDiscovery['source'] = 'getServices';
          try {
            services = await this.client.getServices(info.deviceId);
            // The plugin documents discoverServices() as the explicit Android path when
            // the remote service table may have changed; use it only for an empty/error result.
            if (services.length === 0) {
              await this.client.discoverServices(info.deviceId);
              services = await this.client.getServices(info.deviceId);
              source = 'discoverServices + getServices';
            }
          } catch (firstError) {
            try {
              await this.client.discoverServices(info.deviceId);
              services = await this.client.getServices(info.deviceId);
              source = 'discoverServices + getServices';
            } catch (secondError) {
              throw new NativeDiscoveryError(
                'native service discovery failure',
                discoveryDetails([], source),
                `Native service discovery failed: ${secondError instanceof Error ? secondError.message : String(secondError)}`,
                firstError,
              );
            }
          }
          const discovery = discoveryDetails(services, source);
          const service = services.find(s => normalizeUuid(s.uuid) === normalizeUuid(WRITE_SERVICE));
          if (!service)
            throw new NativeDiscoveryError('required service missing', discovery, `Required service ${WRITE_SERVICE} was not reported by Android.`);
          const characteristic = service.characteristics.find(c => normalizeUuid(c.uuid) === normalizeUuid(WRITE_CHARACTERISTIC));
          if (!characteristic)
            throw new NativeDiscoveryError('required characteristic missing', discovery, `Required characteristic ${WRITE_CHARACTERISTIC} was not reported by Android.`);
          const canWrite = Boolean(characteristic.properties.writeWithoutResponse || characteristic.properties.write);
          if (!canWrite)
            throw new NativeDiscoveryError('characteristic write properties missing', discovery, `Characteristic ${WRITE_CHARACTERISTIC} was found, but Android reported no write capability.`);
          if (dropped || session !== generation) throw new Error('Disconnected during service discovery.');
          connected = true;
          this.remember(info);
          const write = async (bytes: Uint8Array<ArrayBuffer>, withoutResponse: boolean) => {
            if (!connected || session !== generation) throw new Error('Disconnected before native write.');
            const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            // Native operation timeout is shorter than BLEManager's queue watchdog.
            try {
              if (withoutResponse)
                await this.client.writeWithoutResponse(info.deviceId, WRITE_SERVICE, WRITE_CHARACTERISTIC, data, { timeout: 5000 });
              else
                await this.client.write(info.deviceId, WRITE_SERVICE, WRITE_CHARACTERISTIC, data, { timeout: 5000 });
            } catch (error) {
              // An uncertain write must not let later animation packets overtake it.
              // Invalidate this handle; normal bounded reconnect can recover the link.
              if (session === generation) gatt.disconnect();
              throw error;
            }
            if (!connected || session !== generation) throw new Error('Disconnected during native write.');
          };
          const char: BLECharacteristic = {
            properties: { writeWithoutResponse: !!characteristic.properties.writeWithoutResponse },
            ...(characteristic.properties.writeWithoutResponse ? { writeValueWithoutResponse: (b: Uint8Array<ArrayBuffer>) => write(b, true) } : {}),
            ...(characteristic.properties.write ? { writeValueWithResponse: (b: Uint8Array<ArrayBuffer>) => write(b, false) } : {}),
          };
          return { getPrimaryService: async (uuid: string) => {
            if (uuid !== WRITE_SERVICE) throw new Error('Unknown service');
            return { getCharacteristic: async (id: string) => {
              if (id !== WRITE_CHARACTERISTIC) throw new Error('Unknown characteristic');
              return char;
            } };
          } };
        } catch (error) {
          lost();
          await this.client.disconnect(info.deviceId).catch(() => {});
          throw error;
        }
      },
      disconnect: () => {
        ++generation;
        lost();
        disconnecting = this.client.disconnect(info.deviceId).catch(error => {
          this.report('Native Bluetooth disconnect failed: ' + String(error));
        });
      },
    };
    const device: BLEDevice = Object.assign(events, { id: info.deviceId, name: info.name, restoreSide: info.side, gatt });
    this.devices.set(info.deviceId, device);
    return device;
  }
  rememberDeviceSide(deviceId: string, side: Side) {
    const saved = this.saved().find(device => device.deviceId === deviceId);
    if (!saved) return;
    this.remember({ ...saved, side });
  }
}
