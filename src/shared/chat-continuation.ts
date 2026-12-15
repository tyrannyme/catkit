import type { Pack, PackModel } from "./pack.ts";

/**
 * Agents, Luna especially, often end a turn listing defects they could still
 * repair. When a turn saved a revision but left that model in progress, the chat
 * sends one automatic follow-up asking for the repair or the exact blocker.
 * Review-only turns save no revision, so they end normally.
 *
 * Models a conversation's turn revised and left in progress. Another conversation
 * may revise models in the same pack during the turn; only revisions saved by this
 * turn's own tools (`turnId`, from the message that started it) count, so a
 * follow-up never asks it to take over another conversation's work.
 */
export function unfinishedModels(pack: Pack, turnId: string): PackModel[] {
  return pack.models.filter(
    (model) =>
      model.status === "in-progress" &&
      model.revisions.some((revision) => revision.turnId === turnId),
  );
}

export const automaticFollowUpPrefix = "(Automatic follow-up from CatKit)";

export function continuationMessage(models: PackModel[]): string {
  const names = models.map((model) => `${model.name} (${model.id})`).join(", ");
  return `${automaticFollowUpPrefix} ${names} ${models.length === 1 ? "is" : "are"} still in progress after your last turn. If the defects or budget overruns you found can be fixed with your tools, repair them now and review the result, then mark ready if the brief and the user's latest request are met. If something outside your tools blocks them, say exactly what and stop.`;
}

/**
 * A turn whose model connection dropped is resumed once, automatically, after a
 * pause. Usage limits and other failures are left for the user.
 */
export const automaticResumePrefix = "(Automatic resume from CatKit)";
export const automaticResumeDelayMs = 30_000;

export const resumeMessage = `${automaticResumePrefix} The connection to the model dropped during your last turn, and you resume from memory alone. Blender cannot be interrupted, so a build you started may have finished and saved a revision. Before repeating one, check pack_context for revisions saved since that turn began. A generate_3d_model task that timed out may still finish and charge: find its task ID in the chat memory and save it with generate_3d_model's collectTaskId instead of generating again. process_3d_model has no collect: do not rerun a timed-out one; give the user its task ID, since Tripo may still finish and charge it. Never repeat a paid generation the user approved without asking. If you cannot tell whether something took effect, say so instead of repeating it. Then carry on with the user's latest request from where it stopped.`;

/**
 * A turn a restart cut off is picked up once, automatically, when Eve doesn't carry it
 * on itself. A paid or slow call the turn already made may have taken effect, so the
 * agent is told to check before it repeats anything that changes state.
 */
export const automaticRestartPrefix = "(Automatic continuation from CatKit after a restart)";

/** At most this many automatic continuations per conversation within the window. */
export const maxAutomaticContinuations = 3;
export const automaticContinuationWindowMs = 5 * 60_000;

/** Whether another automatic continuation may be sent, given when the earlier ones were. */
export function continuationAllowed(sentAt: readonly number[], now: number): boolean {
  return (
    sentAt.filter((at) => now - at >= 0 && now - at < automaticContinuationWindowMs).length <
    maxAutomaticContinuations
  );
}

/**
 * `tools` are the calls that had started and got no result; `since` is when the cut-off
 * turn began, as an ISO time, so the agent can tell which pack revisions it saved.
 */
export function restartContinuationMessage(tools: readonly string[], since?: string): string {
  const named = [...new Set(tools)];
  const cut = named.length
    ? `These calls had started and have no result: ${named.join(", ")}.`
    : "No call was waiting for a result.";
  const revisions = since
    ? `check which pack revisions were saved since the turn began at ${since}`
    : "check which pack revisions were saved during that turn";
  return `${automaticRestartPrefix} CatKit was restarted during your last turn and cut it short. ${cut} A call may have taken effect even though you never saw its result. Before you repeat anything that changes state, confirm it did not already happen: ${revisions} (pack_context lists them). Never repeat a paid generation the user already approved; look for its result first. If a Tripo task timed out or was cut off, recover it by its task ID (collectTaskId on generate_3d_model) instead of generating again. If you can't tell whether something took effect, say so instead of repeating it. Then carry on with the user's latest request from where it stopped.`;
}

/** Whether a user turn is one CatKit sent itself: a follow-up, a resume or a restart continuation. */
export const isAutomaticMessage = (text: string) =>
  text.startsWith(automaticFollowUpPrefix) ||
  text.startsWith(automaticResumePrefix) ||
  text.startsWith(automaticRestartPrefix);
