import type { Pack, ReferenceImage } from "@shared/pack.ts";
import { assetUrl } from "./asset-url.ts";

/** A pack or model reference image, with where it belongs. */
export type PickableReference = ReferenceImage & { owner: string };

/** Every reference the pack holds: its own, then each model's. */
export function packReferences(pack: Pack): PickableReference[] {
  return [
    ...pack.references.map((reference) => ({ ...reference, owner: "Pack references" })),
    ...pack.models.flatMap((model) =>
      model.references.map((reference) => ({ ...reference, owner: model.name })),
    ),
  ];
}

function Thumb({ packId, path }: { packId: string; path: string }) {
  return (
    <img src={assetUrl(packId, path)} alt="" loading="lazy" decoding="async" draggable={false} />
  );
}

/**
 * The pack's references as thumbnails to choose from. `badges` marks the chosen ones
 * (a number, or the view they fill); `onPick` toggles one. Chosen ones stay clickable at the
 * limit so they can be unchosen; the rest are disabled.
 */
export function ReferencePicker({
  pack,
  badges,
  full,
  disabled,
  label,
  onPick,
}: {
  pack: Pack;
  badges: Record<string, string>;
  /** No more can be chosen. */
  full: boolean;
  disabled?: boolean;
  label: string;
  onPick(referenceId: string): void;
}) {
  const references = packReferences(pack);
  const owners = [...new Set(references.map((reference) => reference.owner))];
  if (!references.length)
    return (
      <p className="generate-hint">
        This pack has no reference images yet. Add some under Assets → References.
      </p>
    );
  return (
    <div className="reference-picker" role="group" aria-label={label}>
      {owners.map((owner) => (
        <div key={owner} className="reference-owner">
          <small>{owner}</small>
          <div className="reference-grid">
            {references
              .filter((reference) => reference.owner === owner)
              .map((reference) => {
                const badge = badges[reference.id];
                return (
                  <button
                    key={reference.id}
                    type="button"
                    className="reference-choice"
                    aria-pressed={badge !== undefined}
                    title={reference.name}
                    aria-label={`${reference.name}${badge ? `, ${badge}` : ""}`}
                    disabled={disabled || (full && badge === undefined)}
                    onClick={() => onPick(reference.id)}
                  >
                    <Thumb packId={pack.id} path={reference.path} />
                    {badge && <b>{badge}</b>}
                  </button>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}
