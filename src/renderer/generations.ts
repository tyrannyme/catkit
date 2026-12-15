import { useSyncExternalStore } from "react";
import type { GenerationJob } from "@shared/generation-jobs.ts";
import { createGenerations, type TrackedJob } from "./generation-store.ts";

export type { ImageRequest, ModelRequest, TrackedJob } from "./generation-store.ts";

async function agentRequest(method: "GET" | "POST", path: string, body?: unknown) {
  const response = await fetch(`${window.catkit.eveOrigin}/catkit/v1/generations${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await window.catkit.eveToken()}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await response.json().catch(() => ({}))) as { job?: GenerationJob; error?: string };
  if (!response.ok || !data.job)
    throw new Error(
      data.error ??
        (response.status === 404
          ? "The agent no longer knows this generation."
          : `The agent answered HTTP ${response.status}.`),
    );
  return { job: data.job };
}

async function agentList(packId: string): Promise<{ jobs: GenerationJob[] }> {
  const response = await fetch(
    `${window.catkit.eveOrigin}/catkit/v1/generations?packId=${encodeURIComponent(packId)}`,
    { headers: { Authorization: `Bearer ${await window.catkit.eveToken()}` } },
  );
  const data = (await response.json().catch(() => ({}))) as { jobs?: GenerationJob[] };
  if (!response.ok || !data.jobs) throw new Error(`The agent answered HTTP ${response.status}.`);
  return { jobs: data.jobs };
}

export const generations = createGenerations({
  request: agentRequest,
  list: agentList,
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

export function useGenerations(): TrackedJob[] {
  return useSyncExternalStore(generations.subscribe, generations.jobs);
}
