/** Where the window loads a pack's image from; see `src/main/asset-protocol.ts`. */
export const assetUrl = (packId: string, path: string): string =>
  `catkit-asset://${packId}/${path.split("/").map(encodeURIComponent).join("/")}`;
