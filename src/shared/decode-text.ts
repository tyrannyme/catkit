/**
 * A text file's contents. PowerShell writes UTF-16, and Notepad can put a mark before UTF-8;
 * Python takes neither. A file without a mark is UTF-8.
 */
export function decodeText(bytes: Uint8Array): string {
  const [first, second] = bytes;
  const encoding =
    first === 0xff && second === 0xfe
      ? "utf-16le"
      : first === 0xfe && second === 0xff
        ? "utf-16be"
        : "utf-8";
  // It leaves out the mark.
  return new TextDecoder(encoding).decode(bytes);
}
