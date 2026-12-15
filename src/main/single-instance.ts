import type { App } from "electron";

/**
 * Keeps a profile to one open app, as its agent's conversations and its ports have one owner.
 * False when another has it: that one was asked to come up, and this one must end. Electron
 * ties the lock to the profile, so a checkout or an app with a profile of its own isn't stopped.
 */
export function claimProfile(
  app: Pick<App, "requestSingleInstanceLock" | "on">,
  first: {
    /** Whether the app is on its way out, which takes as long as its agent needs to stop. */
    quitting(): boolean;
    bringUp(): void;
    /** Opens the app again once it has ended. */
    reopen(): void;
  },
): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  let reopening = false;
  app.on("second-instance", () => {
    if (!first.quitting()) return first.bringUp();
    if (!reopening) first.reopen();
    reopening = true;
  });
  return true;
}
