export const chatThreadHeader = "x-catkit-thread";

/** Only a settled turn can rotate its session; steering and approvals keep it. */
export function freshChatSession(settled: boolean, steer: boolean): boolean {
  return settled && !steer;
}
