/**
 * base.ts — ReactiveElement: light-DOM custom-element base that
 * subscribes to the store for its connected lifetime.
 */
import { AppState, getState, subscribe } from '../store';

export abstract class ReactiveElement extends HTMLElement {
  private _unsub: (() => void) | null = null;

  connectedCallback(): void {
    if (!this._unsub) {
      this._unsub = subscribe((s) => this.onState(s));
      // Initial render after the subclass finished building its DOM
      // (microtask runs once connectedCallback returns).
      queueMicrotask(() => this.onState(getState()));
    }
  }

  disconnectedCallback(): void {
    if (this._unsub) {
      this._unsub();
      this._unsub = null;
    }
  }

  protected abstract onState(s: AppState): void;
}
