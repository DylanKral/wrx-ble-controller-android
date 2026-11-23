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
export interface BluetoothDiagnostics {
  stage: BluetoothFailureStage;
  statusCode?: string;
  message: string;
  elapsedMs: number;
  controller: string;
  timestamp: string;
}
export type { BLETransport as BluetoothProvider } from "./transport";
