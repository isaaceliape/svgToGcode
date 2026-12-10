/**
 * primitives.ts — small shared elements: stat-card, serial-log,
 * status-dot, gcode-progress. Light DOM; styled by the global stylesheet.
 */
import { AppState } from '../store';
import { ReactiveElement } from './base';

// ---------------------------------------------------------------- stat-card

/** `<stat-card label="Paths">` — value is set via the `value` property. */
export class StatCardElement extends HTMLElement {
  static get observedAttributes(): string[] { return ['label']; }
  private _value = '–';

  get value(): string { return this._value; }
  set value(v: string | number) {
    this._value = String(v);
    this.render();
  }

  connectedCallback(): void { this.render(); }
  attributeChangedCallback(): void { this.render(); }

  private render(): void {
    this.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = this._value;
    const span = document.createElement('span');
    span.textContent = this.getAttribute('label') || '';
    this.appendChild(b);
    this.appendChild(span);
  }
}

// ---------------------------------------------------------------- serial-log

/** Ring-buffered serial log rendered into a `<pre class="serial-log">`. */
export class SerialLogElement extends ReactiveElement {
  private pre = document.createElement('pre');
  private lastLog: string[] | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.pre.className = 'serial-log';
    if (this.pre.parentElement !== this) this.appendChild(this.pre);
  }

  protected onState(s: AppState): void {
    if (s.log === this.lastLog) return;
    this.lastLog = s.log;
    this.pre.textContent = s.log.length
      ? s.log.join('\n')
      : (this.getAttribute('placeholder') || '');
    this.pre.scrollTop = this.pre.scrollHeight;
  }
}

// ---------------------------------------------------------------- status-dot

/** Connection dot + label; shows the machine state suffix when connected. */
export class StatusDotElement extends ReactiveElement {
  private dot = document.createElement('span');
  private label = document.createElement('span');

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.contains(this.dot)) {
      this.dot.className = 'dot';
      this.appendChild(this.dot);
      this.appendChild(this.label);
    }
  }

  protected onState(s: AppState): void {
    const on = s.connState === 'connected';
    const busy = s.busy || s.streaming;
    this.dot.className = 'dot' + (on ? ' on' : '') + (busy ? ' busy' : '');
    let text = s.connState === 'connecting' ? 'Connecting…'
      : on ? 'Connected' : 'Not connected';
    if (on && s.machineState) text += ' · ' + s.machineState;
    this.label.textContent = text;
  }
}

// ---------------------------------------------------------------- gcode-progress

export class GcodeProgressElement extends ReactiveElement {
  private prog = document.createElement('progress');
  private label = document.createElement('span');

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.contains(this.prog)) {
      this.prog.max = 100;
      this.prog.value = 0;
      this.appendChild(this.prog);
      this.appendChild(this.label);
      this.label.textContent = '0 lines';
    }
  }

  protected onState(s: AppState): void {
    const p = s.progress;
    if (!p || !p.total) {
      this.prog.value = 0;
      this.label.classList.remove('done');
      this.label.textContent = '0 lines';
      return;
    }
    const pct = Math.round((p.sent / p.total) * 100);
    this.prog.value = pct;
    // Peak moment: a finished plot earns real feedback, not a debug line.
    if (!p.streaming && p.sent >= p.total) {
      this.label.classList.add('done');
      this.label.textContent = `✓ Plot finished · ${p.total} lines`;
      return;
    }
    this.label.classList.remove('done');
    this.label.textContent = `${p.sent}/${p.total} · ${pct}%`;
  }
}
