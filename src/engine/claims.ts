import path from "node:path";
import { readDisposable, writeJson } from "../main/json-file.ts";
import { withFileLock } from "../main/pack-lock.ts";
import { CatkitError } from "../shared/errors.ts";

export interface Target {
  kind: "pack" | "model" | "scene" | "module";
  id: string;
}

export interface Claim extends Target {
  packId: string;
  owner: string;
  note: string;
  expiresAt: string;
}

const lease = 30 * 60 * 1000;
const key = ({ kind, id }: Target) => `${kind}:${id}`;

/**
 * Who said they are working on what, so agents in one pack stay out of each other's
 * way. A claim ends by itself half an hour after its owner last touched the target.
 */
export function createClaims(library: string) {
  const file = path.join(library, "claims.json");
  const current = () =>
    (readDisposable<Claim[]>(file) ?? []).filter(
      (claim) => Date.parse(claim.expiresAt) > Date.now(),
    );
  const change = <T>(edit: (claims: Claim[]) => { claims: Claim[]; result: T }): T =>
    withFileLock(`${file}.lock`, () => {
      const { claims, result } = edit(current());
      writeJson(file, claims);
      return result;
    });
  const held = (claims: Claim[], owner: string, packId: string, targets: Target[]) => {
    const wanted = new Set(targets.map(key));
    return claims.find(
      (claim) =>
        claim.owner !== owner &&
        claim.packId === packId &&
        (claim.kind === "pack" || wanted.has("pack:" + packId) || wanted.has(key(claim))),
    );
  };
  const refuse = (claim: Claim): never => {
    const { owner, note, expiresAt, kind, id } = claim;
    throw new CatkitError(
      "claimed",
      `${owner} is working on this ${kind}${note ? `: ${note}` : ""}.`,
      `Work on something else, or try again after ${expiresAt}.`,
      { owner, note, expiresAt, kind, id },
    );
  };

  return {
    /** Throws when someone else holds a target, and renews the owner's own claims on them. */
    check(owner: string, packId: string, targets: Target[]): void {
      const claims = current();
      const other = held(claims, owner, packId, targets);
      if (other) refuse(other);
      const touched = new Set([...targets.map(key), `pack:${packId}`]);
      const mine = (claim: Claim) =>
        claim.owner === owner && claim.packId === packId && touched.has(key(claim));
      if (claims.some(mine))
        change((latest) => ({
          claims: latest.map((claim) =>
            mine(claim)
              ? { ...claim, expiresAt: new Date(Date.now() + lease).toISOString() }
              : claim,
          ),
          result: undefined,
        }));
    },
    take(owner: string, packId: string, targets: Target[], note: string): Claim[] {
      return change((claims) => {
        const other = held(claims, owner, packId, targets);
        if (other) refuse(other);
        const expiresAt = new Date(Date.now() + lease).toISOString();
        const taken = targets.map((target) => ({ ...target, packId, owner, note, expiresAt }));
        const replaced = new Set(targets.map(key));
        return {
          claims: [
            ...claims.filter((claim) => claim.packId !== packId || !replaced.has(key(claim))),
            ...taken,
          ],
          result: taken,
        };
      });
    },
    /** Ends the owner's claims: the given targets, or all of them in the pack or everywhere. */
    release(owner: string, packId?: string, targets?: Target[]): Claim[] {
      const wanted = targets && new Set(targets.map(key));
      return change((claims) => {
        const ends = (claim: Claim) =>
          claim.owner === owner &&
          (!packId || claim.packId === packId) &&
          (!wanted || wanted.has(key(claim)));
        return {
          claims: claims.filter((claim) => !ends(claim)),
          result: claims.filter(ends),
        };
      });
    },
    list: (packId?: string) => current().filter((claim) => !packId || claim.packId === packId),
  };
}

export type Claims = ReturnType<typeof createClaims>;
