import { useState } from "react";
import { ConnectionPanel } from "../components/ConnectionPanel";
import { ProfileStudio } from "../components/ProfileStudio";
import { useApp } from "../context/AppContext";
import { SimulatorPanel } from "../components/SimulatorPanel";
import { NativeSpeedControls } from "../components/NativeSpeedControls";
import { useBluetooth } from "../context/BluetoothContext";
export function CustomTestingPage({ hidden }: { hidden: boolean }) {
  const app = useApp(),
    bluetooth = useBluetooth(),
    [color, setColor] = useState("#0000ff");
  return (
    <main id="controller-view" hidden={hidden}>
      <div className="kicker">Development · Custom Testing</div>
      <h1>
        Custom Testing{" "}
        <span className="smalltext">v9 · Calibrated sequencer</span>
      </h1>
      <p>
        Experiment with individual factory modes, reusable profile macros, and
        precisely timed transitions. Main-page buttons are assigned here.
      </p>
      <div className="dev-shortcuts">
        <a href="#dev-editor">Profile editor</a>
      </div>
      <div className="note">
        <strong>For parked testing only.</strong> Playback times are
        video-derived estimates, not firmware completion signals. An
        internal-looping effect may continue after the browser stops scheduling;{" "}
        <strong>Stop + solid red</strong> sends a color request. Restore and
        verify factory lights before driving.
      </div>
      <ConnectionPanel />
      <section className="panel diagnostics-panel" aria-labelledby="bluetooth-diagnostics-heading">
        <div className="sectionhead">
          <h2 id="bluetooth-diagnostics-heading">Bluetooth diagnostics</h2>
          {bluetooth.diagnostics && <button type="button" onClick={() => void copyDiagnostics(diagnosticsText(bluetooth.diagnostics!))}>Copy Diagnostics</button>}
        </div>
        {bluetooth.diagnostics ? <dl className="diagnostics-list">
          <dt>Failed stage</dt><dd>{bluetooth.diagnostics.stage}</dd>
          {bluetooth.diagnostics.failureKind && <><dt>Failure type</dt><dd>{bluetooth.diagnostics.failureKind}</dd></>}
          {bluetooth.diagnostics.statusCode && <><dt>GATT status</dt><dd>{bluetooth.diagnostics.statusCode}</dd></>}
          <dt>Error</dt><dd>{bluetooth.diagnostics.message}</dd>
          {bluetooth.diagnostics.discovery && <>
            <dt>Discovery source</dt><dd>{bluetooth.diagnostics.discovery.source}</dd>
            <dt>Services</dt><dd>{bluetooth.diagnostics.discovery.services.join(', ') || 'none reported'}</dd>
            <dt>Characteristics</dt><dd>{bluetooth.diagnostics.discovery.characteristics.map(c => `${c.uuid} [${c.properties.join(', ') || 'no write properties'}]`).join('; ') || 'none reported'}</dd>
          </>}
          <dt>Elapsed</dt><dd>{bluetooth.diagnostics.elapsedMs} ms</dd>
          <dt>Controller</dt><dd>{bluetooth.diagnostics.controller}</dd>
          <dt>Timestamp</dt><dd>{bluetooth.diagnostics.timestamp}</dd>
        </dl> : <p>No failed Bluetooth connection attempts recorded.</p>}
        <p><small>Only the controller name and connection failure details are shown. Device IDs and other private identifiers are omitted.</small></p>
      </section>
      {!hidden && <SimulatorPanel sticky />}
      {!hidden && <NativeSpeedControls />}
      {app.warning && (
        <div className="note" role="alert">
          {app.warning}
        </div>
      )}
      <ProfileStudio />
      <section className="panel">
        <h2>Static RGB</h2>
        <div className="color-row">
          <label htmlFor="dev-color">Choose a color</label>
          <input
            id="dev-color"
            type="color"
            value={color}
            onChange={(e) => {
              setColor(e.target.value);
              app.simulator.setSelectedColor(e.target.value);
            }}
          />
        </div>
        <div className="actions">
          <button type="button" onClick={() => void app.applyColor(color)}>
            Apply color
          </button>
          <button type="button" onClick={() => void app.applyColor("#ff0000")}>
            Set solid red
          </button>
        </div>
        <p>
          Sending static RGB changes the supplemental effect. It does not
          replace or manage factory brake, turn, or reverse functions.
        </p>
      </section>
      <section className="panel">
        <div className="sectionhead">
          <h2>Activity</h2>
          <button type="button" onClick={() => app.setActivity(["Ready."])}>
            Clear
          </button>
        </div>
        <div className="log" role="log" aria-live="polite">
          {app.activity.join("\n")}
        </div>
      </section>
      <p style={{ margin: "18px 0" }}>
        <small>
          FFD5 / FFD9 · Verified chase command 9E0003819800E9 · Mode values use
          observed mode-minus-one encoding. Timing is approximate and browser
          foreground-only. Local storage is browser-specific.
        </small>
      </p>
    </main>
  );
}
function diagnosticsText(d: NonNullable<ReturnType<typeof useBluetooth>["diagnostics"]>) {
  return [
    "Bluetooth connection diagnostics",
    `Failed stage: ${d.stage}`,
    `Failure type: ${d.failureKind ?? "unclassified"}`,
    d.statusCode ? `GATT status: ${d.statusCode}` : "GATT status: unavailable",
    `Error: ${d.message}`,
    ...(d.discovery ? [
      `Discovery source: ${d.discovery.source}`,
      `Services: ${d.discovery.services.join(', ') || "none reported"}`,
      `Characteristics: ${d.discovery.characteristics.map(c => `${c.uuid} [${c.properties.join(', ') || "no write properties"}]`).join('; ') || "none reported"}`,
    ] : []),
    `Elapsed: ${d.elapsedMs} ms`,
    `Controller: ${d.controller}`,
    `Timestamp: ${d.timestamp}`,
  ].join("\n");
}
async function copyDiagnostics(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "true");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  document.execCommand("copy");
  field.remove();
}
