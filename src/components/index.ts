/**
 * index.ts (components) — registers every custom element exactly once.
 * Pages import this module (or it is pulled in via their glue).
 */
import { StatCardElement, SerialLogElement, StatusDotElement, GcodeProgressElement } from './primitives';
import {
  GrblConnectControlsElement, GrblMachineControlsElement,
  GrblSendControlsElement, GrblFilePickerElement, GrblAlertElement
} from './serial';
import {
  GrblDroElement, GrblJogPadElement, GrblMdiElement,
  GrblShortcutsElement, GrblProbeElement, GrblConsoleElement
} from './controller';
import { PreviewCanvasElement } from './preview-canvas';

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
define('grbl-alert', GrblAlertElement);
define('grbl-dro', GrblDroElement);
define('grbl-jog-pad', GrblJogPadElement);
define('grbl-mdi', GrblMdiElement);
define('grbl-shortcuts', GrblShortcutsElement);
define('grbl-probe', GrblProbeElement);
define('grbl-console', GrblConsoleElement);
define('preview-canvas', PreviewCanvasElement);
