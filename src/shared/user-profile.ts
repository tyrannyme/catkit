/** What the user tells CatKit about themselves; the agent credits their work from it. */
export interface UserProfile {
  name?: string;
  website?: string;
  license?: string;
  about?: string;
}

const limits: Record<keyof UserProfile, number> = {
  name: 120,
  website: 300,
  license: 120,
  about: 1000,
};

/** Trim each field, drop empty ones and reject values longer than the field allows. */
export function cleanUserProfile(input: UserProfile): UserProfile {
  const profile: UserProfile = {};
  for (const field of Object.keys(limits) as Array<keyof UserProfile>) {
    const value = input[field];
    if (typeof value !== "string" || !value.trim()) continue;
    if (value.trim().length > limits[field])
      throw new Error(`Keep ${field} under ${limits[field]} characters.`);
    profile[field] = value.trim();
  }
  if (profile.website && !/^https?:\/\/\S+$/i.test(profile.website))
    throw new Error("Enter the website as an http:// or https:// address.");
  return profile;
}
