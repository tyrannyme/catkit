/** Why Windows can't store a file or folder under this name; undefined when it can. */
function notPortable(part: string): string | undefined {
  if (!part) return "it is empty";
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(part)) return "Windows doesn't allow one of its characters";
  if (/[. ]$/.test(part)) return "Windows drops a dot or a space at the end";
  if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))
    return "Windows keeps it for a device";
  return undefined;
}

/** Names that can be extracted and saved safely on Windows. */
export const isPortablePathPart = (part: string): boolean => !notPortable(part);

/** Files that hold provider keys, which backups leave out. */
export const holdsKeys = (name: string): boolean =>
  /^(?:\.env(?:\..*)?|(?:providers|credentials|secrets)\.json)$/i.test(name);

/**
 * Why nothing in a pack can have this name; undefined when it can. Whatever names a file or
 * folder of a pack follows it from the start, so that every pack can be backed up and restored
 * on any system.
 */
export function unusableName(part: string): string | undefined {
  const problem = notPortable(part);
  if (problem) return problem;
  if (["__proto__", "constructor", "prototype"].includes(part))
    return "JavaScript, which reads packs, keeps it for itself";
  return holdsKeys(part) ? "files of that name hold keys, so backups leave them out" : undefined;
}
