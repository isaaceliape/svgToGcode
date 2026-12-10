/**
 * dom-setup.ts — registers happy-dom's global DOM before any component
 * module is imported. Imported FIRST in component test files (ESM
 * executes imports in order, so this runs before the component code).
 */
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
