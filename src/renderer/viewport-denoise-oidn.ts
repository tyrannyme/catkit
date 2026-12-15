import { initUNetFromURL } from "oidn-web";
import weightsUrl from "./assets/oidn/rt_hdr_alb_nrm.tza?url";
import type { DenoiseSource } from "./viewport-denoise.ts";

/**
 * oidn-web and the OIDN weights, loaded the first time a trace finishes. The weights
 * ship with the app (Vite emits them next to the renderer), so nothing is fetched
 * from the network.
 */
export const oidn: DenoiseSource = { initUNetFromURL, weightsUrl };
