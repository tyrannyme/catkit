import { useEffect, useState } from "react";
import { COLLISION_LABELS, describeCollision, type ModelCollision } from "@shared/collision.ts";
import { selectedRevision, type PackModel } from "@shared/pack.ts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** The model's collision setting and what the selected version collides as in a release. */
export function ModelCollisionField({
  packId,
  model,
  onChange,
}: {
  packId: string;
  model: PackModel;
  onChange(collision: ModelCollision | null): void;
}) {
  const revisionId = selectedRevision(model)?.id;
  const setting = model.collision;
  const [hint, setHint] = useState("");
  useEffect(() => {
    let current = true;
    void window.catkit
      .modelCollision(packId, model.id)
      .then((result) => {
        if (!current) return;
        setHint(
          !result
            ? "Added to the GLB when a release is built."
            : result.collision
              ? `In a release: ${describeCollision(result.collision)}, for Godot.`
              : `No collision: this model ${result.without}.`,
        );
      })
      .catch(() => {
        if (current) setHint("");
      });
    return () => {
      current = false;
    };
  }, [packId, model.id, revisionId, setting]);
  return (
    <>
      <label className="context-field">
        Collision
        <Select
          value={setting ?? "auto"}
          onValueChange={(value) => onChange(value === "auto" ? null : (value as ModelCollision))}
        >
          <SelectTrigger aria-label="Collision">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Fit automatically</SelectItem>
            {Object.entries(COLLISION_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {hint && <p className="context-field-hint">{hint}</p>}
    </>
  );
}
