export type Origin = "agent" | "manual";

/** Words an error for whoever asked: the agent is told what to ask, the user what to do. */
export const worded = (origin: Origin, agent: string, person: string) =>
  origin === "manual" ? person : agent;
