/** What a failed tool call said went wrong, for showing under its row. */

/** Kept whole for the tooltip; the row shows the first {@link ERROR_DISPLAY_LENGTH} characters. */
const ERROR_KEEP_LENGTH = 1000;
export const ERROR_DISPLAY_LENGTH = 240;

/** Shown for a call that was still running when the turn stopped. */
export const INTERRUPTED_ERROR = "Stopped before it finished.";
/**
 * Shown for a call whose input was still arriving when the turn ended well: Eve reports a
 * call whose input fails validation only as that input, never as a request or a result.
 */
export const INVALID_INPUT_ERROR =
  "Never ran: the agent's request for it was incomplete or invalid.";
export const DECLINED_ERROR = "Not run: approval was declined.";
/** Shown for a call still waiting for approval when the turn stopped. */
export const UNAPPROVED_ERROR = "Not run: the turn stopped before it was approved.";

type Fields = Record<string, unknown> | undefined;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const flat = value.replace(/\s+/g, " ").trim();
  return flat ? flat.slice(0, ERROR_KEEP_LENGTH) : undefined;
}

function object(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A string, or the message of an `{ code, message }` envelope. */
function message(value: unknown): string | undefined {
  return text(value) ?? text(object(value)?.message);
}

/**
 * The reason a failed call gave: the output as a string, `output.error` (a string or
 * `{ message }`), `output.message`, `output.reason`, then the result's or the event's own
 * error. A call the user declined says so; otherwise nothing, and the row keeps just its mark.
 */
export function toolErrorText(
  data: Fields,
  action: Fields,
  output: unknown,
  rejected = data?.status === "rejected",
): string | undefined {
  const out = object(output);
  return (
    message(output) ??
    message(out?.error) ??
    text(out?.message) ??
    text(out?.reason) ??
    message(action?.error) ??
    message(data?.error) ??
    (rejected ? DECLINED_ERROR : undefined)
  );
}

/** One line's worth for the row; the tooltip has the rest. */
export function displayError(error: string): string {
  return error.length > ERROR_DISPLAY_LENGTH
    ? `${error.slice(0, ERROR_DISPLAY_LENGTH - 1).trimEnd()}…`
    : error;
}
