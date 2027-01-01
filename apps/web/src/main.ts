// Reihenfolge ist sicherheitsrelevant: Trusted-Types-Policy vor jedem anderen Code (ADR-015)
import './trusted-types.js';
import './zod-config.js';
import './styles.css';
import { App } from './ui/app.js';
import { registerServiceWorker } from './ui/platform.js';

const root = document.getElementById('app');
if (!root) throw new Error('#app fehlt');
const app = new App(root);
let applyUpdate: (() => void) | null = null;
app.onReloadRequested = () => {
  if (applyUpdate) applyUpdate();
  else window.location.reload();
};
registerServiceWorker((apply) => {
  applyUpdate = apply;
  app.showUpdateAvailable();
});
void app.start();
