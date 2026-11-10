import { z } from 'zod';

// Muss vor allen Schema-Definitionen ausgewertet werden (erster Import in main.ts):
// verhindert zods Function()-Probe, die unter script-src 'self' eine CSP-Verletzung meldet.
z.config({ jitless: true });
