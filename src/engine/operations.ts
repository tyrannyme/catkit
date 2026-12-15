import type { Operation } from "./operation.ts";
import { buildOperations } from "./operations/build.ts";
import { fileOperations } from "./operations/files.ts";
import { packOperations } from "./operations/packs.ts";
import { releaseOperations } from "./operations/release.ts";
import { reviewOperations } from "./operations/review.ts";
import { systemOperations } from "./operations/system.ts";
import { toolOperations } from "./operations/agent-tools.ts";

/** Everything CatKit does for an agent or a shell, in the order help and lists show it. */
export const operations: Operation[] = [
  ...packOperations,
  ...toolOperations,
  ...buildOperations,
  ...fileOperations,
  ...reviewOperations,
  ...releaseOperations,
  ...systemOperations,
];
