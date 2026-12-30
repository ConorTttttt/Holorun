import { setWorkerUrl } from 'maplibre-gl';
// MapLibre finds its worker relative to its own module, which no longer exists once Vite has
// bundled it. Without this, production builds load no worker and draw no routes at all.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);
