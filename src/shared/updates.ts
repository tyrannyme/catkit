/** A newer CatKit release, from first sight until it is installed. */
export type UpdateState =
  | { status: "none" }
  | { status: "available"; version: string; failed: boolean }
  | { status: "downloading"; version: string; progress: number }
  | { status: "ready"; version: string };
