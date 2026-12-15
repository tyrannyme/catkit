import { useEffect, useState } from "react";
import type { SavedEndpoint } from "@shared/providers.ts";

export type EndpointModels = { models?: string[]; error?: string };

/** What each endpoint says it has, asked when shown and again after `reads` changes. */
export function useEndpointModels(
  endpoints: readonly SavedEndpoint[],
  reads = 0,
): Record<string, EndpointModels> {
  const [answers, setAnswers] = useState<Record<string, EndpointModels>>({});
  const asked = JSON.stringify(endpoints);
  useEffect(() => {
    let current = true;
    setAnswers({});
    for (const { name } of endpoints)
      window.catkit
        .endpointModels(name)
        .then(
          (models): EndpointModels => ({ models }),
          (cause: unknown) => ({ error: errorMessage(cause) }),
        )
        .then((answer) => {
          if (current) setAnswers((known) => ({ ...known, [name]: answer }));
        });
    return () => {
      current = false;
    };
  }, [asked, reads]);
  return answers;
}

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
