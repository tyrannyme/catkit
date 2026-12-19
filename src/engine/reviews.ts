import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OpenReview, ReviewCandidate, ReviewImage } from "../../agent/lib/ready-review.ts";
import { readDisposable, writeJson } from "../main/json-file.ts";
import { CatkitError } from "../shared/errors.ts";

/** A review whose renders wait for a verdict from an agent or a person. */
export interface PendingReview extends OpenReview {
  id: string;
  by: "agent" | "person";
  owner: string;
  createdAt: string;
  /** Pack-relative images, each with what it shows. */
  images: ReviewImage[];
  /** What each candidate was held to, and measured at. */
  briefs: (Pick<
    ReviewCandidate,
    "id" | "name" | "brief" | "measurements" | "contacts" | "twinOf"
  > & {
    findings?: string[];
  })[];
}

const kept = 7 * 24 * 60 * 60 * 1000;

type ReviewPictures = Pick<PendingReview, "packId" | "images"> & {
  briefs: { id: string; name: string }[];
};

/** Reviews waiting for a verdict, on disk: the answer may come after the engine restarted. */
export function createReviews(library: string) {
  const folder = path.join(library, "reviews");
  const fileOf = (id: string) => path.join(folder, `${id}.json`);
  const picturesOf = (id: string) => path.join(folder, "finished", `${id}.json`);
  // Keep the image index out of the scan for waiting reviews and discard the verdict inputs.
  const finish = ({ id, packId, images, briefs }: PendingReview) => {
    writeJson(picturesOf(id), {
      packId,
      images: images.filter((image) => image.modelId),
      briefs: briefs.map(({ id, name }) => ({ id, name })),
    } satisfies ReviewPictures);
    fs.rmSync(fileOf(id), { force: true });
  };
  const all = () => {
    if (!fs.existsSync(folder)) return [];
    return fs
      .readdirSync(folder)
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => readDisposable<PendingReview>(path.join(folder, name)) ?? [])
      .filter((review) => {
        if (Date.now() - Date.parse(review.createdAt) < kept) return true;
        finish(review);
        return false;
      });
  };
  /** Takes models out of a review, which ends with its last one. */
  const settle = (review: PendingReview, modelIds: string[]) => {
    const candidates = review.candidates.filter((item) => !modelIds.includes(item.modelId));
    if (candidates.length) writeJson(fileOf(review.id), { ...review, candidates });
    else finish(review);
  };
  return {
    open(
      review: OpenReview,
      candidates: ReviewCandidate[],
      images: ReviewImage[],
      who: { by: "agent" | "person"; owner: string },
    ): string {
      let id: string;
      do {
        id = `review-${randomBytes(4).toString("hex")}`;
      } while (fs.existsSync(fileOf(id)) || fs.existsSync(picturesOf(id)));
      // The new renders replace any of the same models still waiting for a verdict.
      for (const other of all())
        if (other.packId === review.packId && other.mode === review.mode)
          settle(
            other,
            candidates.map((item) => item.id),
          );
      writeJson(fileOf(id), {
        ...review,
        ...who,
        id,
        createdAt: new Date().toISOString(),
        images,
        briefs: candidates.map(({ id, name, brief, measurements, contacts, twinOf, previous }) => ({
          id,
          name,
          brief,
          measurements,
          ...(contacts && { contacts }),
          ...(twinOf && { twinOf }),
          ...(previous?.defects.length && { findings: previous.defects }),
        })),
      } satisfies PendingReview);
      return id;
    },
    read(id: string): PendingReview {
      const review = /^review-[0-9a-f]+$/.test(id) && readDisposable<PendingReview>(fileOf(id));
      if (review) return review;
      throw new CatkitError(
        "not_found",
        `No review ${id} waits for a verdict.`,
        "Run review again for those models.",
      );
    },
    pictures(id: string): ReviewPictures {
      const saved = /^review-[0-9a-f]+$/.test(id) && readDisposable<ReviewPictures>(picturesOf(id));
      return saved || this.read(id);
    },
    settle(id: string, modelIds: string[]): void {
      settle(this.read(id), modelIds);
    },
    list: (packId?: string) =>
      all()
        .filter((review) => !packId || review.packId === packId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

export type Reviews = ReturnType<typeof createReviews>;
