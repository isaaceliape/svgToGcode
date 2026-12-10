/**
 * serial.ts (components) — the shared serial "chrome": connection
 * controls, machine buttons, send controls and the G-code file picker.
 * These replace the panels duplicated between index.html and
 * controller.html; all behavior lives in actions.ts.
 */
import {
  cancelStream, connect, disconnect, pauseStream, resumeStream, sendRaw,
  setJob, streamJob, writeRealtime
} from '../actions';
import { AppState, update } from '../store';
import { ReactiveElement } from './base';

// ---------------------------------------------------------------- connect-controls

export class GrblConnectControlsElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <div class="field-row connect-row">
        <div class="field">
          <label>Baud rate</label>
          <select class="baud">
            <option value="9600">9600</option>
            <option value="115200" selected>115200 (GRBL default)</option>
            <option value="250000">250000</option>
          </select>
        </div>
        <div class="field">
          <label>Connection</label>
          <div class="btn-row" style="margin:0;">
            <button class="connect primary">🔌 Connect</button>
            <button class="disconnect" disabled>Disconnect</button>
          </div>
        </div>
      </div>
      <p class="serial-note connect-hint" style="display:none;">Pick your plotter's USB port in the browser dialog. GRBL prints its greeting once the port opens.</p>`;
    (this.querySelector('.connect') as HTMLButtonElement).addEventListener('click', () => {
      const select = this.querySelector('.baud') as HTMLSelectElement;
      connect(parseInt(select.value, 10) || 115200);
    });
    (this.querySelector('.disconnect') as HTMLButtonElement).addEventListener('click', () => {
      disconnect();
    });
  }

  protected onState(s: AppState): void {
    const c = this.querySelector('.connect') as HTMLButtonElement | null;
    if (!c) return;
    const d = this.querySelector('.disconnect') as HTMLButtonElement;
    const sel = this.querySelector('.baud') as HTMLSelectElement;
    const row = this.querySelector('.connect-row') as HTMLElement;
    const hint = this.querySelector('.connect-hint') as HTMLElement;
    const offline = s.connState === 'disconnected';
    c.disabled = !offline;
    d.disabled = offline;
    sel.disabled = !offline;
    // Once connected, collapse to a compact status row; the picker
    // controls are only relevant when disconnected.
    row.style.display = s.connState === 'connected' ? 'none' : '';
    hint.style.display = s.connState === 'connecting' ? '' : 'none';
  }
}

// ---------------------------------------------------------------- machine-controls

export class GrblMachineControlsElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <div class="btn-row">
        <button class="home">⌂ Home ($H)</button>
        <button class="unlock">Unlock ($X)</button>
        <button class="settings">Settings ($$)</button>
        <button class="hold" title="Feed hold: pause motion now">⏸ Hold (!)</button>
        <button class="resume" title="Cycle resume">▶ Resume (~)</button>
      </div>`;
    (this.querySelector('.home') as HTMLButtonElement).addEventListener('click', () => sendRaw('$H'));
    (this.querySelector('.unlock') as HTMLButtonElement).addEventListener('click', () => sendRaw('$X'));
    (this.querySelector('.settings') as HTMLButtonElement).addEventListener('click', () => sendRaw('$$'));
    (this.querySelector('.hold') as HTMLButtonElement).addEventListener('click', () => writeRealtime('!'));
    (this.querySelector('.resume') as HTMLButtonElement).addEventListener('click', () => writeRealtime('~'));
  }

  protected onState(s: AppState): void {
    const offline = s.connState !== 'connected' || s.busy;
    this.querySelectorAll('button').forEach((b) => { (b as HTMLButtonElement).disabled = offline; });
  }
}

// ---------------------------------------------------------------- send-controls

export class GrblSendControlsElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <div class="btn-row">
        <button class="send primary">▶ Send to plotter</button>
        <button class="pause" disabled>⏸ Pause</button>
        <button class="cont" disabled>⏵ Continue</button>
        <button class="cancel" disabled>✕ Cancel</button>
      </div>`;
    (this.querySelector('.send') as HTMLButtonElement).addEventListener('click', () => {
      // Pages may intercept (e.g. index.html adds a safety confirm);
      // default action streams the current job.
      const ev = new CustomEvent('send', { cancelable: true });
      this.dispatchEvent(ev);
      if (!ev.defaultPrevented) streamJob();
    });
    (this.querySelector('.pause') as HTMLButtonElement).addEventListener('click', () => pauseStream());
    (this.querySelector('.cont') as HTMLButtonElement).addEventListener('click', () => resumeStream());
    (this.querySelector('.cancel') as HTMLButtonElement).addEventListener('click', () => {
      cancelStream();
      (this.querySelector('.cancel') as HTMLButtonElement).disabled = true;
    });
  }

  protected onState(s: AppState): void {
    const send = this.querySelector('.send') as HTMLButtonElement | null;
    if (!send) return;
    const online = s.connState === 'connected';
    send.disabled = !online || !s.job || s.busy || s.streaming;
    (this.querySelector('.pause') as HTMLButtonElement).disabled = !s.streaming || s.paused;
    (this.querySelector('.cont') as HTMLButtonElement).disabled = !s.streaming || !s.paused;
    (this.querySelector('.cancel') as HTMLButtonElement).disabled = !s.streaming;
  }
}

// ---------------------------------------------------------------- alert banner

/** Loud failure state: amber for machine alarms, red for connection /
 *  stream errors. Offers recovery actions; dismissible. */
export class GrblAlertElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <div class="grbl-alert" style="display:none;">
        <span class="alert-mark">▲</span>
        <span class="alert-text"></span>
        <button class="alert-unlock" title="Unlock after an alarm">Unlock ($X)</button>
        <button class="alert-home" title="Re-home the machine">⌂ Home ($H)</button>
        <button class="alert-dismiss" title="Dismiss">✕</button>
      </div>`;
    (this.querySelector('.alert-unlock') as HTMLButtonElement).addEventListener('click', () => sendRaw('$X'));
    (this.querySelector('.alert-home') as HTMLButtonElement).addEventListener('click', () => sendRaw('$H'));
    (this.querySelector('.alert-dismiss') as HTMLButtonElement).addEventListener('click', () => update({ alert: null }));
  }

  protected onState(s: AppState): void {
    const box = this.querySelector('.grbl-alert') as HTMLElement | null;
    if (!box) return;
    const a = s.alert;
    if (!a) { box.style.display = 'none'; return; }
    box.style.display = 'flex';
    box.className = 'grbl-alert ' + (a.level === 'alarm' ? 'alarm' : 'error');
    (this.querySelector('.alert-text') as HTMLElement).textContent = a.text;
    const alarm = a.level === 'alarm';
    (this.querySelector('.alert-unlock') as HTMLButtonElement).style.display = alarm ? '' : 'none';
    (this.querySelector('.alert-home') as HTMLButtonElement).style.display = alarm ? '' : 'none';
    (this.querySelector('.alert-mark') as HTMLElement).textContent = alarm ? '▲' : '✕';
  }
}

// ---------------------------------------------------------------- file-picker

export class GrblFilePickerElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    const zone = document.createElement('div');
    zone.className = 'dropzone';
    zone.innerHTML = `
      <strong>Load a .gcode file</strong><br>
      or <label style="color:var(--color-accent); cursor:pointer; text-decoration:underline;">choose a file</label>
      <input type="file" accept=".gcode,.nc,.ngc,.txt,text/plain" hidden>`;
    const info = document.createElement('p');
    info.className = 'serial-note';
    info.innerHTML = '<span class="file-name">No file loaded</span> <span class="file-info"></span>';
    this.appendChild(zone);
    this.appendChild(info);

    const input = zone.querySelector('input') as HTMLInputElement;
    zone.querySelector('label')!.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const f = input.files![0];
      if (f) this.readFile(f);
    });
    ['dragenter', 'dragover'].forEach((ev) => {
      zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('drag'); });
    });
    zone.addEventListener('drop', (e) => {
      const f = (e as DragEvent).dataTransfer!.files[0];
      if (f) this.readFile(f);
    });
  }

  private readFile(f: File): void {
    const reader = new FileReader();
    reader.onload = () => setJob(f.name, String(reader.result));
    reader.readAsText(f);
  }

  protected onState(s: AppState): void {
    const name = this.querySelector('.file-name') as HTMLElement | null;
    if (!name) return;
    name.textContent = s.job ? s.job.name : 'No file loaded';
    (this.querySelector('.file-info') as HTMLElement).textContent =
      s.job ? `${s.job.lines} lines to send` : '';
  }
}
