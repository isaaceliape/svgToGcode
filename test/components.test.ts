// Component tests — run: bun test
// Needs a DOM, so components are dynamically imported after dom-setup.
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import './dom-setup';

// Element types come from type-only imports (erased at runtime — no
// module evaluation before the DOM exists).
import type {
  StatCardElement, SerialLogElement, StatusDotElement, GcodeProgressElement
} from '../src/components/primitives';
import type {
  GrblConnectControlsElement, GrblSendControlsElement
} from '../src/components/serial';
import type {
  GrblMdiElement, GrblShortcutsElement, GrblProbeElement
} from '../src/components/controller';

// Runtime modules imported inside beforeAll, after the DOM exists.
let store: typeof import('../src/store');
let actions: typeof import('../src/actions');

const el = <T extends HTMLElement>(tag: string): T =>
  document.createElement(tag) as T;

beforeAll(async () => {
  store = await import('../src/store');
  actions = await import('../src/actions');
  await import('../src/components'); // registers all custom elements
});

afterAll(() => {
  // Disconnect everything so subscriptions don't leak across files.
  document.body.innerHTML = '';
});

describe('store', () => {
  test('update batches notifications into one microtask pass', async () => {
    let calls = 0;
    const un = store.subscribe(() => { calls++; });
    store.update({ busy: true });
    store.update({ busy: false });
    expect(calls).toBe(0);            // nothing yet — batched
    await Promise.resolve();          // flush microtask
    expect(calls).toBe(1);            // one pass for both updates
    un();
  });

  test('appendLog keeps a bounded ring buffer with new references', async () => {
    const s0 = store.getState().log;
    store.appendLog('line 1');
    const s1 = store.getState().log;
    expect(s1).toEqual(['line 1']);
    expect(s1).not.toBe(s0);          // new reference so components can diff
    for (let i = 0; i < 500; i++) store.appendLog('x' + i);
    expect(store.getState().log.length).toBe(400); // capped
    expect(store.getState().log[399]).toBe('x499');
  });

  test('setJog persists distances/feeds into state', async () => {
    store.setJog(10, 1500);
    expect(store.getState().jogDist).toBe(10);
    expect(store.getState().jogFeed).toBe(1500);
  });
});

describe('stat-card', () => {
  test('value property and label attribute render b/span', async () => {
    const card = el<StatCardElement>('stat-card');
    card.setAttribute('label', 'Paths');
    document.body.appendChild(card);
    card.value = 42;
    expect(card.querySelector('b')!.textContent).toBe('42');
    expect(card.querySelector('span')!.textContent).toBe('Paths');
    card.remove();
  });
});

describe('serial-log', () => {
  test('renders a pre and follows appended log lines', async () => {
    const logEl = el<SerialLogElement>('serial-log');
    logEl.setAttribute('placeholder', 'nothing yet');
    document.body.appendChild(logEl);
    await Promise.resolve();          // let the initial render microtask run
    const pre = logEl.querySelector('pre')!;
    expect(pre).not.toBeNull();
    store.appendLog('hello from test');
    await Promise.resolve();
    expect(pre.textContent).toContain('hello from test');
    logEl.remove();
  });
});

describe('status-dot', () => {
  test('reflects connState and busy', async () => {
    const dot = el<StatusDotElement>('status-dot');
    document.body.appendChild(dot);
    await Promise.resolve();
    store.update({ connState: 'connected', busy: false, streaming: false, machineState: 'Idle' });
    await Promise.resolve();
    expect(dot.querySelector('.dot')!.className).toContain('on');
    expect(dot.textContent).toContain('Connected · Idle');
    store.update({ connState: 'disconnected' });
    await Promise.resolve();
    expect(dot.textContent).toContain('Not connected');
    dot.remove();
  });
});

describe('gcode-progress', () => {
  test('renders sent/total and percentage', async () => {
    const p = el<GcodeProgressElement>('gcode-progress');
    document.body.appendChild(p);
    await Promise.resolve();
    store.update({ progress: { sent: 25, total: 100, streaming: true } });
    await Promise.resolve();
    expect(p.querySelector('span')!.textContent).toBe('25/100 · 25%');
    expect((p.querySelector('progress') as HTMLProgressElement).value).toBe(25);
    p.remove();
  });
});

describe('connect-controls', () => {
  test('buttons follow connection state', async () => {
    const c = el<GrblConnectControlsElement>('grbl-connect-controls');
    document.body.appendChild(c);
    await Promise.resolve();
    store.update({ connState: 'connected' });
    await Promise.resolve();
    expect((c.querySelector('.connect') as HTMLButtonElement).disabled).toBe(true);
    expect((c.querySelector('.disconnect') as HTMLButtonElement).disabled).toBe(false);
    store.update({ connState: 'disconnected' });
    await Promise.resolve();
    expect((c.querySelector('.connect') as HTMLButtonElement).disabled).toBe(false);
    c.remove();
  });
});

describe('send-controls', () => {
  test('send disabled without a job; enabled with job + connection', async () => {
    const c = el<GrblSendControlsElement>('grbl-send-controls');
    document.body.appendChild(c);
    await Promise.resolve();
    store.update({ connState: 'connected', job: { name: 'a.gcode', text: 'G21', lines: 1 }, busy: false, streaming: false });
    await Promise.resolve();
    expect((c.querySelector('.send') as HTMLButtonElement).disabled).toBe(false);
    store.update({ job: null });
    await Promise.resolve();
    expect((c.querySelector('.send') as HTMLButtonElement).disabled).toBe(true);
    c.remove();
  });
});

describe('mdi', () => {
  test('defaults render; add + remove persist to localStorage', async () => {
    localStorage.removeItem('controller.mdi.v1');
    const m = el<GrblMdiElement>('grbl-mdi');
    document.body.appendChild(m);
    await Promise.resolve();
    expect(m.querySelectorAll('.mdi-btn').length).toBe(4); // seeded defaults

    (m.querySelector('.mdi-label') as HTMLInputElement).value = 'Test';
    (m.querySelector('.mdi-cmd') as HTMLInputElement).value = 'G0 X0';
    (m.querySelector('.mdi-add') as HTMLButtonElement).click();
    expect(m.querySelectorAll('.mdi-btn').length).toBe(5);
    const saved = JSON.parse(localStorage.getItem('controller.mdi.v1')!);
    expect(saved[saved.length - 1]).toEqual({ label: 'Test', cmd: 'G0 X0' });

    // Remove the added button.
    m.querySelectorAll('.mdi-del')[4].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(m.querySelectorAll('.mdi-btn').length).toBe(4);
    m.remove();
    localStorage.removeItem('controller.mdi.v1');
  });
});

describe('shortcuts', () => {
  test('click-to-capture then keydown rebinds and persists', async () => {
    localStorage.removeItem('controller.keys.v1');
    const s = el<GrblShortcutsElement>('grbl-shortcuts');
    document.body.appendChild(s);
    await Promise.resolve();
    const homeRow = () => s.querySelectorAll('.key-row button')[9] as HTMLButtonElement; // Home ($H) row
    expect(homeRow().textContent).toContain('click to set');
    homeRow().click();
    expect(homeRow().textContent).toContain('press a key…');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(homeRow().textContent).toBe('k');
    const saved = JSON.parse(localStorage.getItem('controller.keys.v1')!);
    expect(saved.home).toBe('k');
    s.remove();
    localStorage.removeItem('controller.keys.v1');
  });
});

describe('probe', () => {
  test('start button follows connection/busy; result text from store', async () => {
    const p = el<GrblProbeElement>('grbl-probe');
    document.body.appendChild(p);
    await Promise.resolve();
    store.update({ connState: 'connected', busy: true });
    await Promise.resolve();
    expect((p.querySelector('.probe-start') as HTMLButtonElement).disabled).toBe(true);
    store.update({ busy: false, probeMessage: 'Probe contact at Z -1.020 mm (direction 1).' });
    await Promise.resolve();
    expect((p.querySelector('.probe-start') as HTMLButtonElement).disabled).toBe(false);
    expect(p.querySelector('.probe-result')!.textContent).toContain('Probe contact');
    p.remove();
  });
});

describe('actions', () => {
  test('sendRaw without a connection is a no-op', async () => {
    const before = store.getState().log.length;
    await actions.sendRaw('$H');
    expect(store.getState().log.length).toBe(before); // nothing logged, no crash
  });

  test('streamJob without a connection/job is a no-op', async () => {
    expect(store.getState().streaming).toBe(false);
    await actions.streamJob();
    expect(store.getState().streaming).toBe(false);
  });
});
