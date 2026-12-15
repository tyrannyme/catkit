import { useState } from "react";
import type { SceneShot } from "@shared/pack.ts";
import { Camera, X } from "@/icons.tsx";
import {
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
} from "@/components/ui/menu.tsx";
import { Modal } from "./modal.tsx";
import "./generate-dialog.css";
import "./array-dialog.css";

/** The scene's saved shots, at the end of the viewport's camera menu. */
export function ShotsMenu({
  shots,
  worldShotId,
  onLook,
  onUpdate,
  onWorld,
  onRemove,
  onSave,
}: {
  shots: readonly SceneShot[];
  /** The shot builds are shown through, if it is one of these. */
  worldShotId: string | undefined;
  /** Moves the view to the shot's, and plays its film if it has one. */
  onLook(shot: SceneShot): void;
  /** Moves the shot to the view as it is now. */
  onUpdate(shot: SceneShot): void;
  onWorld(shot: SceneShot, use: boolean): void;
  onRemove(shot: SceneShot): void;
  onSave(): void;
}) {
  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        <MenuLabel>Shots</MenuLabel>
        {shots.map((shot) => (
          <MenuSubmenu key={shot.id}>
            <MenuSubmenuTrigger title={`${shot.width} × ${shot.height} pixels`}>
              {shot.name}
              {shot.film ? ` · ${shot.film.seconds} s` : ""}
              {shot.id === worldShotId ? " · world" : ""}
            </MenuSubmenuTrigger>
            <MenuContent side="inline-end">
              <MenuItem onClick={() => onLook(shot)}>
                {shot.film ? "Play its film" : "Look through it"}
              </MenuItem>
              <MenuItem onClick={() => onUpdate(shot)}>Move it to this view</MenuItem>
              <MenuCheckboxItem
                checked={shot.id === worldShotId}
                title={`Show every new build in this scene, at ${shot.width} × ${shot.height}`}
                onCheckedChange={(use) => onWorld(shot, use)}
              >
                Use as the pack’s world
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem onClick={() => onRemove(shot)}>Remove</MenuItem>
            </MenuContent>
          </MenuSubmenu>
        ))}
        <MenuItem onClick={onSave}>Save view as shot…</MenuItem>
      </MenuGroup>
    </>
  );
}

export interface ShotRequest {
  name: string;
  width: number;
  height: number;
  world: boolean;
}

/** Names the view as it is now, with the picture size it is for. */
export function ShotDialog({
  shots,
  onClose,
  onSave,
}: {
  shots: readonly SceneShot[];
  onClose(): void;
  onSave(request: ShotRequest): void;
}) {
  const last = shots.at(-1);
  const [name, setName] = useState(last ? `Shot ${shots.length + 1}` : "Game");
  const [width, setWidth] = useState(String(last?.width ?? 1280));
  const [height, setHeight] = useState(String(last?.height ?? 720));
  const [world, setWorld] = useState(false);
  const fits = (value: string) =>
    Number.isInteger(Number(value)) && Number(value) >= 64 && Number(value) <= 4096;
  const problem = !name.trim()
    ? "Give the shot a name."
    : !fits(width) || !fits(height)
      ? "Width and height are whole numbers from 64 to 4096."
      : null;
  const replaces = shots.some(
    (shot) => shot.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  );
  const pixels = (id: string, text: string, value: string, set: (value: string) => void) => (
    <div className="generate-field">
      <label htmlFor={id}>{text}</label>
      <span className="array-number">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min="64"
          max="4096"
          value={value}
          onChange={(event) => set(event.target.value)}
        />
        <span aria-hidden="true">px</span>
      </span>
    </div>
  );
  return (
    <Modal label="Save view as shot" className="generate-modal array-modal" onClose={onClose}>
      <form
        className="generate-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (problem) return;
          onSave({ name: name.trim(), width: Number(width), height: Number(height), world });
        }}
      >
        <header className="generate-head">
          <span className="generate-icon">
            <Camera size={20} aria-hidden="true" />
          </span>
          <div>
            <h2>Save view as shot</h2>
            <span>This camera, at the size its picture is seen</span>
          </div>
          <button type="button" className="generate-close" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="generate-body">
          <div className="generate-field">
            <label htmlFor="shot-name">Name</label>
            <input
              id="shot-name"
              type="text"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="generate-row">
            {pixels("shot-width", "Width", width, setWidth)}
            {pixels("shot-height", "Height", height, setHeight)}
          </div>
          <label className="array-check">
            <input
              type="checkbox"
              checked={world}
              onChange={(event) => setWorld(event.target.checked)}
            />
            Use as the pack’s world
          </label>
          <small className="generate-hint">
            Every new build is then also shown in this scene, at this size.
          </small>
        </div>
        {problem && (
          <p className="generate-error" role="alert">
            {problem}
          </p>
        )}
        <footer className="generate-foot">
          <span />
          <div className="generate-actions">
            <button type="button" className="secondary-button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={Boolean(problem)}>
              {replaces ? "Replace shot" : "Save shot"}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
