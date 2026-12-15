import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type FoundBrowser = { path: string; source: string };

type Machine = {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  exists(file: string): boolean;
  list(folder: string): string[];
};

const thisMachine: Machine = {
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  exists: (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false,
  list: (folder) => {
    try {
      return fs.readdirSync(folder);
    } catch {
      return [];
    }
  },
};

/** Installed browsers, best first. Edge ships with Windows, so there is always one there. */
function* installed({ platform, env, home }: Machine): Generator<FoundBrowser> {
  if (platform === "win32") {
    const programs: Array<[string, string]> = [
      ["Google Chrome", "Google\\Chrome\\Application\\chrome.exe"],
      ["Microsoft Edge", "Microsoft\\Edge\\Application\\msedge.exe"],
      ["Chromium", "Chromium\\Application\\chrome.exe"],
      ["Brave", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
    ];
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA];
    for (const [source, file] of programs)
      for (const root of roots) if (root) yield { source, path: path.win32.join(root, file) };
  } else if (platform === "darwin") {
    for (const name of ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"])
      for (const root of ["/Applications", `${home}/Applications`])
        yield { source: name, path: `${root}/${name}.app/Contents/MacOS/${name}` };
  } else {
    const commands: Array<[string, string[]]> = [
      ["Google Chrome", ["google-chrome-stable", "google-chrome"]],
      ["Chromium", ["chromium", "chromium-headless-shell", "chromium-browser"]],
      ["Microsoft Edge", ["microsoft-edge-stable", "microsoft-edge"]],
      ["Brave", ["brave-browser", "brave"]],
    ];
    const folders = (env.PATH ?? "").split(":").filter(Boolean);
    for (const [source, names] of commands)
      for (const name of names)
        for (const folder of folders) yield { source, path: path.posix.join(folder, name) };
  }
}

/** Browsers Playwright or Puppeteer already downloaded for other projects, newest first. */
function* cached(machine: Machine): Generator<FoundBrowser> {
  const { platform, env, home, list } = machine;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const caches =
    platform === "win32"
      ? env.LOCALAPPDATA
      : platform === "darwin"
        ? join(home, "Library", "Caches")
        : (env.XDG_CACHE_HOME ?? join(home, ".cache"));
  const exe = platform === "win32" ? ".exe" : "";
  const newest = (names: string[]) =>
    names.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const browsersPath = env.PLAYWRIGHT_BROWSERS_PATH;
  const playwright =
    browsersPath && browsersPath !== "0" ? browsersPath : caches && join(caches, "ms-playwright");
  if (playwright) {
    const entries = list(playwright);
    for (const entry of newest(
      entries.filter((name) => /^chromium_headless_shell-\d+$/.test(name)),
    ))
      for (const folder of list(join(playwright, entry)))
        for (const name of ["chrome-headless-shell", "headless_shell"])
          yield {
            source: "Playwright",
            path: join(playwright, entry, folder, `${name}${exe}`),
          };
  }
  const puppeteer =
    env.PUPPETEER_CACHE_DIR ??
    join(platform === "win32" ? home : join(home, ".cache"), "puppeteer");
  const shells = join(puppeteer, "chrome-headless-shell");
  for (const build of newest(list(shells)))
    for (const folder of list(join(shells, build)))
      yield {
        source: "Puppeteer",
        path: join(shells, build, folder, `chrome-headless-shell${exe}`),
      };
}

/**
 * The Chromiums to render with, best first: only the one `CATKIT_BROWSER` names, else the
 * installed browsers and then those another tool already downloaded. Nothing is ever
 * downloaded here.
 */
export function findBrowsers(machine: Machine = thisMachine): FoundBrowser[] {
  const explicit = machine.env.CATKIT_BROWSER;
  if (explicit) return [{ path: explicit, source: "CATKIT_BROWSER" }];
  return [...installed(machine), ...cached(machine)].filter(({ path }) => machine.exists(path));
}
