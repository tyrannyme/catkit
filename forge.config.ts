import path from "node:path";
import { MakerZIP } from "@electron-forge/maker-zip";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { MakerAppImage, MakerNSIS } from "./forge/maker-electron-builder.ts";
import { copyResources, keepEnglishLocale } from "./forge/resources.ts";

const config: ForgeConfig = {
  packagerConfig: {
    executableName: "catkit",
    name: "CatKit",
    icon: "assets/icon",
    asar: true,
  },
  // CatKit loads no native modules; Forge would otherwise compile the optional ones Eve brings.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    packageAfterExtract: (_config, electron) => keepEnglishLocale(electron),
    // `app` is resources/app, which becomes app.asar.
    packageAfterCopy: (_config, app) => copyResources(process.cwd(), path.dirname(app)),
  },
  makers: [new MakerAppImage({}), new MakerNSIS({}), new MakerZIP({})],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: "src/main/main.ts",
          config: "vite.main.config.mts",
          target: "main",
        },
        {
          entry: "src/preload/preload.ts",
          config: "vite.preload.config.mts",
          target: "preload",
        },
      ],
      renderer: [
        {
          name: "main_window",
          config: "vite.renderer.config.mts",
        },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      // The agent server runs under CatKit's own executable (src/main/eve.ts), so
      // nobody has to install Node.
      [FuseV1Options.RunAsNode]: true,
      // CatKit sets no cookies, and encrypting them can ask for the desktop's keyring password.
      [FuseV1Options.EnableCookieEncryption]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
