/** The licences whose full text a release can carry from their name alone. */
export const knownLicenses = {
  "CC0-1.0": {
    name: "Creative Commons Zero v1.0 Universal",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
  },
  "CC-BY-4.0": {
    name: "Creative Commons Attribution 4.0 International",
    url: "https://creativecommons.org/licenses/by/4.0/",
  },
  "CC-BY-SA-4.0": {
    name: "Creative Commons Attribution-ShareAlike 4.0 International",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
} as const;

export type KnownLicense = keyof typeof knownLicenses;

/**
 * The licence a short name means, such as "CC0" or "cc by 4.0". Attribution licences need
 * their version, since earlier ones have other terms.
 */
export function knownLicense(text: string): KnownLicense | null {
  const name = text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/^creativecommons(?=zero|attribution)/, "cc")
    .replace(/^cczero/, "cc0")
    .replace(/^ccattribution/, "ccby")
    .replace(/^ccbysharealike/, "ccbysa")
    .replace(/^cc0(v?10)?(universal)?$/, "cc010")
    .replace(/(?:v?40)(international)?$/, "40");
  const found = { cc010: "CC0-1.0", ccby40: "CC-BY-4.0", ccbysa40: "CC-BY-SA-4.0" } as const;
  return found[name as keyof typeof found] ?? null;
}

/** Whether a licence field holds only a name, such as "MIT", and not terms anybody can read. */
export const isLicenseName = (text: string): boolean =>
  text.trim().length <= 60 && !/[\n:/]/.test(text.trim()) && text.trim().split(/\s+/).length <= 6;

/** What LICENSE.txt will hold, for checks that run before a build. */
export function describeLicense(text: string): string {
  const known = knownLicense(text);
  if (known) return `${knownLicenses[known].name} (${known}), in full`;
  const first = text.trim().split("\n")[0]!;
  return `Your own text: ${first.length > 120 ? `${first.slice(0, 120)}…` : first}`;
}
