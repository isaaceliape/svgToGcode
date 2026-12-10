/**
 * store.ts — tiny typed pub/sub store shared by the UI components.
 *
 * One store per page (each page bundle is standalone). State updates are
 * batched per microtask, so a burst of GRBL status-report fields causes
 * one render pass across all subscribed components, not one per field.
 *
 * No runtime dependencies; the existing SerialPortConnection stays
 * unchanged and pushes into this store via actions.ts.
 */

export type ConnState = 'disconnected' | 'connecting' | 'connected';
export type JogAxis = 'X' | 'Y' | 'Z';

export interface Job {
  name: string;
  text: string;
  lines: number; // prepared (comment-stripped) line count
}

export interface Progress {
  sent: number;
  total: number;
  streaming: boolean;
}

export interface Alert {
  level: 'alarm' | 'error';
  text: string;
}

export interface AppState {
  connState: ConnState;
  baud: number | null;
  busy: boolean;        // a command / probe is awaiting its "ok"
  streaming: boolean;   // a G-code job is being streamed
  paused: boolean;      // stream paused (feed hold)
  job: Job | null;
  progress: Progress | null;
  alert: Alert | null;  // loud failure state (alarm / stream error)
  log: string[];        // serial log lines (ring buffer, immutable refs)
  machineState: string | null;
  wpos: number[] | null;
  mpos: number[] | null;
  wco: number[] | null;
  feed: number | null;
  spindle: number | null;
  overrides: [number, number, number] | null;
  probeMessage: string | null;
  jogDist: number;
  jogFeed: number;
}

const LOG_MAX = 400;

const state: AppState = {
  connState: 'disconnected',
  baud: null,
  busy: false,
  streaming: false,
  paused: false,
  job: null,
  progress: null,
  alert: null,
  log: [],
  machineState: null,
  wpos: null,
  mpos: null,
  wco: null,
  feed: null,
  spindle: null,
  overrides: null,
  probeMessage: null,
  jogDist: 1,
  jogFeed: 3000
};

type Listener = (s: AppState) => void;
const listeners = new Set<Listener>();
let scheduled = false;

export function getState(): AppState {
  return state;
}

export function update(patch: Partial<AppState>): void {
  Object.assign(state, patch);
  if (!scheduled) {
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      listeners.forEach((l) => l(state));
    });
  }
}

/** Subscribe to state changes; returns an unsubscribe function. */
export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** Append one log line; the array reference changes so components can diff. */
export function appendLog(text: string): void {
  const log = state.log.concat(text);
  if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
  update({ log });
}

export function setJog(dist: number, feed: number): void {
  update({ jogDist: dist, jogFeed: feed });
}
