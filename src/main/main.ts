import { becomeCommand, commandWords } from "./command.ts";

// The app's program is also its `catkit` command, which needs no window and no Electron.
const words = commandWords(process.argv, process.defaultApp);
if (words) becomeCommand(process.defaultApp ? process.argv[1]! : process.resourcesPath, words);
else
  import("./studio.ts").catch((error: unknown) => {
    // Thrown outside the promise, Electron shows it.
    process.nextTick(() => {
      throw error;
    });
  });
