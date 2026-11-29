export type Side = "left" | "right";
export const sides: Side[] = ["left", "right"];
export const names: Record<Side, string> = {
  left: "Dream-CF4B",
  right: "Dream-A90F",
};
export interface BLEState {
  connected: Record<Side, boolean>;
  pending: Record<Side, boolean>;
  message: string;
  transport: string;
  revision: number;
  diagnostics: BluetoothDiagnostics | null;
}
export type BluetoothFailureStage = "scan" | "connect" | "service discovery" | "characteristic discovery";
export type BluetoothFailureKind =
  | "required service missing"
  | "required characteristic missing"
  | "characteristic write properties missing"
  | "native service discovery failure";
export interface BluetoothDiscoveryCharacteristic {
  uuid: string;
  properties: string[];
}
export interface BluetoothDiscovery {
  services: string[];
  characteristics: BluetoothDiscoveryCharacteristic[];
  source: "getServices" | "discoverServices + getServices";
}
export interface BluetoothDiagnostics {
  stage: BluetoothFailureStage;
  failureKind?: BluetoothFailureKind;
  statusCode?: string;
  message: string;
  elapsedMs: number;
  controller: string;
  timestamp: string;
  discovery?: BluetoothDiscovery;
}
export type { BLETransport as BluetoothProvider } from "./transport";
