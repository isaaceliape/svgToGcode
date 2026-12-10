/**
 * index.ts (components) — registers every custom element exactly once.
 * Pages import this module (or it is pulled in via their glue).
 */
import { StatCardElement, SerialLogElement, StatusDotElement, GcodeProgressElement } from './primitives';
import {
  GrblConnectControlsElement, GrblMachineControlsElement,
  GrblSendControlsElement, GrblFilePickerElement
} from './serial';

function define(tag: string, cls: CustomElementConstructor): void {
  if (!customElements.get(tag)) customElements.define(tag, cls);
}

define('stat-card', StatCardElement);
define('serial-log', SerialLogElement);
define('status-dot', StatusDotElement);
define('gcode-progress', GcodeProgressElement);
define('grbl-connect-controls', GrblConnectControlsElement);
define('grbl-machine-controls', GrblMachineControlsElement);
define('grbl-send-controls', GrblSendControlsElement);
define('grbl-file-picker', GrblFilePickerElement);
