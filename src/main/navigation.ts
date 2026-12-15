/**
 * Whether a navigation stays on CatKit's own page. Every file: URL has the origin
 * "null", so a packaged build, loaded from a file, compares the whole path: a file
 * dropped on the window must not replace the app.
 */
export function staysInApp(target: string, current: string): boolean {
  if (!current) return false;
  const to = new URL(target);
  const from = new URL(current);
  return to.protocol === "file:" || from.protocol === "file:"
    ? to.protocol === from.protocol && to.pathname === from.pathname
    : to.origin === from.origin;
}
