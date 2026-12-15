import { writeFile } from "node:fs/promises";
import path from "node:path";
import { MakerBase, type MakerOptions } from "@electron-forge/maker-base";
import { buildForge, type PackagerOptions, type PublishOptions } from "app-builder-lib";

/** Hands Forge's packaged app to an electron-builder target, set up in package.json's `build`. */
abstract class MakerElectronBuilder extends MakerBase<Record<string, never>> {
  abstract target: string;
  abstract defaultPlatforms: ["linux"] | ["win32"];

  isSupportedOnCurrentPlatform(): boolean {
    return process.platform === this.defaultPlatforms[0];
  }

  make(options: MakerOptions): Promise<string[]> {
    const targets = [`${this.target}:${options.targetArch}`];
    const buildOptions = {
      ...(options.targetPlatform === "win32" ? { win: targets } : { linux: targets }),
      publish: "never",
    } satisfies PackagerOptions & PublishOptions;
    return buildForge({ dir: options.dir }, buildOptions);
  }
}

export class MakerAppImage extends MakerElectronBuilder {
  name = "appimage";
  target = "appimage";
  defaultPlatforms: ["linux"] = ["linux"];
}

export class MakerNSIS extends MakerElectronBuilder {
  name = "nsis";
  target = "nsis";
  defaultPlatforms: ["win32"] = ["win32"];

  /** Says where updates come from. electron-builder writes it itself for AppImages, but not for an app Forge packaged. */
  async make(options: MakerOptions): Promise<string[]> {
    const { name, build } = options.packageJSON;
    await writeFile(
      path.join(options.dir, "resources", "app-update.yml"),
      // JSON is YAML. The folder is the one electron-builder gives the installer.
      JSON.stringify({ ...build.publish, updaterCacheDirName: `${name}-updater` }),
    );
    return super.make(options);
  }
}
