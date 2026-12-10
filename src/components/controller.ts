/**
 * controller.ts (components) — the controller-page widgets: DRO,
 * jog pad, MDI buttons, remappable shortcuts, Z-probe and console.
 * All behavior goes through actions.ts; persistence is per component.
 */
import {
  jog, jogXY, probe as probeAction, sendRaw, stopJog, writeRealtime
} from '../actions';
import { JogAxis, AppState, getState, setJog, update } from '../store';
import { ReactiveElement } from './base';
import { StatCardElement } from './primitives';

// ---------------------------------------------------------------- grbl-dro

export class GrblDroElement extends ReactiveElement {
  private built = false;
  private wpos: StatCardElement[] = [];
  private mpos: StatCardElement[] = [];
  private wco: StatCardElement[] = [];
  private runFeed!: StatCardElement;
  private runSpindle!: StatCardElement;
  private runOv!: StatCardElement;
  private mposRow!: HTMLElement;
  private wcoRow!: HTMLElement;
  private infoRow!: HTMLElement;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    const axes = ['X', 'Y', 'Z', 'A', 'B', 'C'];
    const mkRow = (className: string, prefix: string, labels: string[]): StatCardElement[] => {
      const row = document.createElement('div');
      row.className = className;
      const cards = labels.map((l) => {
        const card = document.createElement('stat-card') as StatCardElement;
        card.setAttribute('label', prefix + l);
        card.value = '–';
        row.appendChild(card);
        return card;
      });
      this.appendChild(row);
      return cards;
    };
    this.wpos = mkRow('dro', '', axes);
    this.mpos = mkRow('dro dro-mpos', 'MPos ', axes);
    this.wco = mkRow('dro dro-wco', 'WCO ', axes);
    this.mposRow = this.querySelector('.dro-mpos') as HTMLElement;
    this.wcoRow = this.querySelector('.dro-wco') as HTMLElement;
    this.mposRow.style.display = 'none';
    this.wcoRow.style.display = 'none';

    this.infoRow = document.createElement('div');
    this.infoRow.className = 'stats dro-info';
    this.infoRow.style.display = 'none';
    const mk = (label: string): StatCardElement => {
      const card = document.createElement('stat-card') as StatCardElement;
      card.setAttribute('label', label);
      this.infoRow.appendChild(card);
      return card;
    };
    this.runFeed = mk('Feed (mm/min)');
    this.runSpindle = mk('Spindle (RPM)');
    this.runOv = mk('Ov F·R·S (%)');
    this.appendChild(this.infoRow);

    const row = document.createElement('div');
    row.className = 'btn-row';
    const refresh = document.createElement('button');
    refresh.textContent = '? Refresh position';
    refresh.addEventListener('click', () => sendRaw('?'));
    row.appendChild(refresh);
    this.appendChild(row);
  }

  protected onState(s: AppState): void {
    if (!this.built) return;
    // Derive whichever position set is missing from the other + WCO.
    let wpos = s.wpos;
    let mpos = s.mpos;
    if (!wpos && mpos && s.wco) wpos = mpos.map((v, i) => v - (s.wco![i] ?? 0));
    if (!mpos && wpos && s.wco) mpos = wpos.map((v, i) => v + (s.wco![i] ?? 0));
    const fill = (cards: StatCardElement[], values: number[] | null): void => {
      for (let i = 0; i < 6; i++) {
        const has = values && values.length > i;
        cards[i].value = has ? values![i].toFixed(3) : '–';
        if (i >= 3) cards[i].style.display = has ? '' : 'none';
      }
    };
    fill(this.wpos, wpos);
    fill(this.mpos, mpos);
    fill(this.wco, s.wco);
    this.mposRow.style.display = mpos ? '' : 'none';
    this.wcoRow.style.display = s.wco ? '' : 'none';
    this.infoRow.style.display = s.feed !== null || s.overrides ? '' : 'none';
    if (s.feed !== null) this.runFeed.value = s.feed.toFixed(0);
    if (s.spindle !== null) this.runSpindle.value = s.spindle.toFixed(0);
    if (s.overrides) {
      this.runOv.value = `F ${s.overrides[0]} · R ${s.overrides[1]} · S ${s.overrides[2]}%`;
    }
  }
}

// ---------------------------------------------------------------- grbl-jog-pad

export class GrblJogPadElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <div class="jog-row">
        <div class="field">
          <label>Distance (mm)</label>
          <input class="jog-dist" type="number" value="1" min="0.01" step="0.1" list="jog-dist-presets">
          <datalist id="jog-dist-presets">
            <option value="0.1"></option>
            <option value="1"></option>
            <option value="10"></option>
            <option value="50"></option>
          </datalist>
        </div>
        <div class="field">
          <label>Feed (mm/min)</label>
          <input class="jog-feed" type="number" value="3000" step="100" min="10">
        </div>
        <button class="jog-stop">✕ Stop jog</button>
      </div>
      <div class="jogpad">
        <button class="jog" data-x="-1" data-y="1">↖</button>
        <button class="jog" data-y="1">↑</button>
        <button class="jog" data-x="1" data-y="1">↗</button>
        <button class="jog" data-x="-1">←</button>
        <span class="spacer"></span>
        <button class="jog" data-x="1">→</button>
        <button class="jog" data-x="-1" data-y="-1">↙</button>
        <button class="jog" data-y="-1">↓</button>
        <button class="jog" data-x="1" data-y="-1">↘</button>
      </div>
      <div class="zpad">
        <button class="jog" data-axis="Z" data-sign="1">Z ↑</button>
        <button class="jog" data-axis="Z" data-sign="-1">Z ↓</button>
      </div>
      <p class="serial-note">Arrow keys jog X/Y (Page Up / Page Down for Z) when the page has focus. Diagonal buttons move both axes at the set distance. GRBL v1.1+ required for <code>$J</code> jogging.</p>`;
    this.querySelectorAll('.jog[data-x], .jog[data-axis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = btn as HTMLElement;
        if (b.dataset.axis) {
          jog(b.dataset.axis as JogAxis, parseFloat(b.dataset.sign!));
        } else {
          jogXY(
            b.dataset.x ? 'X' : null, b.dataset.x ? parseFloat(b.dataset.x) : 0,
            b.dataset.y ? 'Y' : null, b.dataset.y ? parseFloat(b.dataset.y) : 0
          );
        }
      });
    });
    (this.querySelector('.jog-stop') as HTMLButtonElement).addEventListener('click', () => stopJog());
    const dist = this.querySelector('.jog-dist') as HTMLInputElement;
    const feed = this.querySelector('.jog-feed') as HTMLInputElement;
    const push = () => setJog(parseFloat(dist.value) || 1, parseFloat(feed.value) || 3000);
    dist.addEventListener('change', push);
    feed.addEventListener('change', push);
    // Sync the fields with anything restored into the store.
    const s = getState();
    dist.value = String(s.jogDist);
    feed.value = String(s.jogFeed);
  }

  protected onState(s: AppState): void {
    const offline = s.connState !== 'connected' || s.busy;
    this.querySelectorAll('.jog, .jog-stop').forEach((b) => {
      (b as HTMLButtonElement).disabled = offline;
    });
  }
}

// ---------------------------------------------------------------- grbl-mdi

const MDI_STORE = 'controller.mdi.v1';
interface MdiButton { label: string; cmd: string; }

function loadMdi(): MdiButton[] {
  try {
    const raw = JSON.parse(localStorage.getItem(MDI_STORE) || '');
    if (Array.isArray(raw)) {
      return raw.filter((b: MdiButton) => b && typeof b.label === 'string' && typeof b.cmd === 'string');
    }
  } catch { /* first visit — fall through to defaults */ }
  return [
    { label: '⌂ Go to origin', cmd: 'G0 X0 Y0' },
    { label: 'Pen up (M5)', cmd: 'M5' },
    { label: 'Pen down (M3 S90)', cmd: 'M3 S90' },
    { label: 'Settings ($$)', cmd: '$$' }
  ];
}

export class GrblMdiElement extends ReactiveElement {
  private built = false;
  private mdi: MdiButton[] = loadMdi();
  private list!: HTMLElement;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <p class="serial-note">One-click G-code commands. Saved in this browser (localStorage).</p>
      <div class="btn-row mdi-list"></div>
      <div class="field-row">
        <div class="field"><label>New button label</label><input class="mdi-label" placeholder="Pen down"></div>
        <div class="field"><label>Command</label><input class="mdi-cmd" placeholder="M3 S90"></div>
      </div>
      <div class="btn-row"><button class="mdi-add">＋ Add button</button></div>`;
    this.list = this.querySelector('.mdi-list') as HTMLElement;
    this.renderMdi();
    (this.querySelector('.mdi-add') as HTMLButtonElement).addEventListener('click', () => {
      const label = (this.querySelector('.mdi-label') as HTMLInputElement).value.trim();
      const cmd = (this.querySelector('.mdi-cmd') as HTMLInputElement).value.trim();
      if (!label || !cmd) return;
      this.mdi.push({ label, cmd });
      this.save();
      this.renderMdi();
      (this.querySelector('.mdi-label') as HTMLInputElement).value = '';
      (this.querySelector('.mdi-cmd') as HTMLInputElement).value = '';
    });
  }

  private save(): void {
    localStorage.setItem(MDI_STORE, JSON.stringify(this.mdi));
  }

  private renderMdi(): void {
    this.list.innerHTML = '';
    if (!this.mdi.length) {
      const empty = document.createElement('span');
      empty.style.cssText = 'color:var(--muted); font-size:0.85rem;';
      empty.textContent = 'No buttons yet. Add one below.';
      this.list.appendChild(empty);
    }
    this.mdi.forEach((b, i) => {
      const btn = document.createElement('button');
      btn.className = 'mdi-btn';
      btn.textContent = b.label;
      btn.title = b.cmd;
      btn.addEventListener('click', () => { sendRaw(b.cmd); });
      const edit = document.createElement('button');
      edit.textContent = '✎';
      edit.className = 'mdi-edit';
      edit.title = 'Edit button (loads it into the form below)';
      edit.addEventListener('click', () => {
        (this.querySelector('.mdi-label') as HTMLInputElement).value = b.label;
        (this.querySelector('.mdi-cmd') as HTMLInputElement).value = b.cmd;
        (this.querySelector('.mdi-label') as HTMLInputElement).focus();
      });
      const del = document.createElement('button');
      del.textContent = '✕';
      del.className = 'mdi-del';
      del.title = 'Remove button';
      del.addEventListener('click', () => {
        this.mdi.splice(i, 1);
        this.save();
        this.renderMdi();
      });
      this.list.appendChild(btn);
      this.list.appendChild(edit);
      this.list.appendChild(del);
    });
  }

  protected onState(s: AppState): void {
    const offline = s.connState !== 'connected' || s.busy;
    this.querySelectorAll('.mdi-btn').forEach((b) => { (b as HTMLButtonElement).disabled = offline; });
  }
}

// ---------------------------------------------------------------- grbl-shortcuts

type ActionId = 'jogX-' | 'jogX+' | 'jogY-' | 'jogY+' | 'jogZ-' | 'jogZ+'
  | 'jogStop' | 'hold' | 'resume' | 'home' | 'unlock' | 'refresh';

interface ShortcutDef { id: ActionId; label: string; key: string; }

const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'jogX-', label: 'Jog X −', key: 'ArrowLeft' },
  { id: 'jogX+', label: 'Jog X +', key: 'ArrowRight' },
  { id: 'jogY-', label: 'Jog Y −', key: 'ArrowDown' },
  { id: 'jogY+', label: 'Jog Y +', key: 'ArrowUp' },
  { id: 'jogZ-', label: 'Jog Z −', key: 'PageDown' },
  { id: 'jogZ+', label: 'Jog Z +', key: 'PageUp' },
  { id: 'jogStop', label: 'Stop jog', key: 'Escape' },
  { id: 'hold', label: 'Feed hold', key: 'h' },
  { id: 'resume', label: 'Resume', key: 'r' },
  { id: 'home', label: 'Home ($H)', key: '' },
  { id: 'unlock', label: 'Unlock ($X)', key: '' },
  { id: 'refresh', label: 'Refresh position', key: '' }
];

const KEY_STORE = 'controller.keys.v1';

function keyLabel(key: string): string {
  const pretty: Record<string, string> = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    PageUp: 'PgUp', PageDown: 'PgDn', Escape: 'Esc', ' ': 'Space'
  };
  return pretty[key] || key;
}

function runAction(action: ActionId): void {
  switch (action) {
    case 'jogX-': jog('X', -1); break;
    case 'jogX+': jog('X', 1); break;
    case 'jogY-': jog('Y', -1); break;
    case 'jogY+': jog('Y', 1); break;
    case 'jogZ-': jog('Z', -1); break;
    case 'jogZ+': jog('Z', 1); break;
    case 'jogStop': stopJog(); break;
    case 'hold': writeRealtime('!'); break;
    case 'resume': writeRealtime('~'); break;
    case 'home': sendRaw('$H'); break;
    case 'unlock': sendRaw('$X'); break;
    case 'refresh': sendRaw('?'); break;
  }
}

export class GrblShortcutsElement extends ReactiveElement {
  private built = false;
  private keyBindings: Record<string, string> = {
    ...Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.key])),
    ...JSON.parse(localStorage.getItem(KEY_STORE) || '{}')
  };
  private captureAction: ActionId | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <p class="serial-note">Click a binding, then press the new key. Saved in this browser.</p>
      <div class="keys-list"></div>`;
    this.renderKeys();
    // Global key handling lives with this component.
    document.addEventListener('keydown', this.onKeyDown);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('keydown', this.onKeyDown);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    // Shortcut capture works even while an input has focus.
    if (this.captureAction) {
      e.preventDefault();
      if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
        // If another action already uses this key, take it over.
        for (const id of Object.keys(this.keyBindings)) {
          if (this.keyBindings[id] === e.key && id !== this.captureAction) delete this.keyBindings[id];
        }
        this.keyBindings[this.captureAction] = e.key;
        localStorage.setItem(KEY_STORE, JSON.stringify(this.keyBindings));
        this.captureAction = null;
        this.renderKeys();
      }
      return;
    }
    if (getState().connState !== 'connected' || getState().busy) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const action = Object.keys(this.keyBindings).find((id) => this.keyBindings[id] === e.key);
    if (action) { e.preventDefault(); runAction(action as ActionId); }
  };

  private renderKeys(): void {
    const list = this.querySelector('.keys-list') as HTMLElement;
    if (!list) return;
    list.innerHTML = '';
    SHORTCUT_DEFS.forEach((def) => {
      const row = document.createElement('div');
      row.className = 'key-row';
      const label = document.createElement('span');
      label.textContent = def.label;
      const btn = document.createElement('button');
      const capturing = this.captureAction === def.id;
      btn.textContent = capturing
        ? 'press a key…'
        : (this.keyBindings[def.id] ? keyLabel(this.keyBindings[def.id]) : 'click to set');
      if (capturing) btn.className = 'capturing';
      btn.addEventListener('click', () => {
        this.captureAction = capturing ? null : def.id;
        this.renderKeys();
      });
      row.appendChild(label);
      row.appendChild(btn);
      list.appendChild(row);
    });
  }

  protected onState(_s: AppState): void { /* bindings are static per press */ }
}

// ---------------------------------------------------------------- grbl-probe

export class GrblProbeElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <p class="serial-note">Touch-off with a conductive plate on the probe input (GRBL <code>G38.2</code>):
        probe down until contact, set Z0 at the plate top, then lift.</p>
      <div class="field-row">
        <div class="field"><label>Probe travel (mm, negative)</label><input class="probe-target" type="number" value="-5" step="0.5"></div>
        <div class="field"><label>Plate thickness (mm)</label><input class="probe-plate" type="number" value="1" step="0.1"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Probe feed (mm/min)</label><input class="probe-feed" type="number" value="100" step="10" min="1"></div>
        <div class="field"><label>Lift after probe (mm)</label><input class="probe-lift" type="number" value="5" step="0.5"></div>
      </div>
      <div class="btn-row"><button class="probe-start">▼ Probe Z &amp; set zero</button></div>
      <p class="serial-note probe-result"></p>`;
    (this.querySelector('.probe-start') as HTMLButtonElement).addEventListener('click', () => {
      const num = (cls: string, def: number): number => {
        const n = parseFloat((this.querySelector(cls) as HTMLInputElement).value);
        return isNaN(n) ? def : n;
      };
      const result = this.querySelector('.probe-result') as HTMLElement;
      const travel = num('.probe-target', -5);
      const plate = num('.probe-plate', 1);
      const feed = Math.max(1, Math.min(num('.probe-feed', 100), 1000));
      const lift = num('.probe-lift', 5);
      // Physical-safety guards: never probe upward, never through the plate.
      if (travel >= 0) {
        result.textContent = 'Probe travel must be negative: the probe moves down toward the plate.';
        result.classList.add('warning');
        return;
      }
      if (Math.abs(travel) <= plate) {
        result.textContent = `Probe travel (${travel} mm) must be longer than the plate thickness (${plate} mm), or the probe stops before contact.`;
        result.classList.add('warning');
        return;
      }
      result.classList.remove('warning');
      probeAction(travel, plate, feed, lift);
    });
  }

  protected onState(s: AppState): void {
    const start = this.querySelector('.probe-start') as HTMLButtonElement | null;
    if (start) start.disabled = s.connState !== 'connected' || s.busy;
    const result = this.querySelector('.probe-result') as HTMLElement | null;
    if (result) result.textContent = s.probeMessage ?? '';
  }
}

// ---------------------------------------------------------------- grbl-console

export class GrblConsoleElement extends ReactiveElement {
  private built = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.built) return;
    this.built = true;
    this.innerHTML = `
      <input class="console-input" placeholder="e.g. $$" disabled autocomplete="off" spellcheck="false">
      <div class="btn-row"><button class="console-send primary" disabled>Send</button></div>`;
    const input = this.querySelector('.console-input') as HTMLInputElement;
    const send = this.querySelector('.console-send') as HTMLButtonElement;
    const submit = () => {
      sendRaw(input.value);
      input.value = '';
      input.focus();
    };
    send.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  protected onState(s: AppState): void {
    const input = this.querySelector('.console-input') as HTMLInputElement | null;
    if (!input) return;
    const offline = s.connState !== 'connected';
    input.disabled = offline;
    (this.querySelector('.console-send') as HTMLButtonElement).disabled = offline || s.busy;
  }
}
