import { removeTemporary, sweepTemporary, temporaryFolder } from "../src/main/temporary.ts";

// Tests make many temporary folders. All of a run's are in one, so a run that is killed leaves
// a single folder, which the next run removes.
let folder: string;

export function globalSetup(): void {
  sweepTemporary();
  folder = temporaryFolder("tests");
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = folder;
}

export const globalTeardown = (): void => removeTemporary(folder);
