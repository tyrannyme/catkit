import { useState } from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Check, Copy, MoreHorizontal, Pencil, Plus, Trash2, X } from "@/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu.tsx";
import type { Pack, PlaygroundScene } from "@shared/pack.ts";
import { createEmptyScene, duplicateScene } from "@shared/scene-management.ts";
import "./scene-picker.css";

interface ScenePickerProps {
  packId: string;
  scenes: PlaygroundScene[];
  activeScene: PlaygroundScene;
  onSelect(id: string): void;
  onCreated(pack: Pack, id: string): void;
  /** Renames the open scene, as one undo step. */
  onRename(name: string): Promise<void>;
}

export function ScenePicker({
  packId,
  scenes,
  activeScene,
  onSelect,
  onCreated,
  onRename,
}: ScenePickerProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function save(scene: PlaygroundScene): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const pack = await window.catkit.setScene(packId, scene);
      onCreated(pack, scene.id);
      setRenaming(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function uniqueName(baseName: string): string {
    let name = baseName;
    let suffix = 2;
    while (scenes.some((scene) => scene.name.toLocaleLowerCase() === name.toLocaleLowerCase()))
      name = `${baseName} ${suffix++}`;
    return name;
  }

  function newScene(): void {
    if (busy) return;
    void save(createEmptyScene(uniqueName(`Scene ${scenes.length + 1}`)));
  }

  async function duplicate(): Promise<void> {
    if (busy) return;
    await save(duplicateScene(activeScene, uniqueName(`${activeScene.name} copy`)));
  }

  function rename(): void {
    const name = draft.trim();
    if (!name || busy) return;
    if (name === activeScene.name) {
      setRenaming(false);
      return;
    }
    if (
      scenes.some(
        (scene) =>
          scene.id !== activeScene.id &&
          scene.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      )
    ) {
      setError("A scene with this name already exists.");
      return;
    }
    setBusy(true);
    setError(null);
    void onRename(name)
      .then(() => setRenaming(false))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  }

  async function remove(): Promise<void> {
    if (busy || scenes.length <= 1) return;
    setBusy(true);
    setError(null);
    try {
      const pack = await window.catkit.deleteScene(packId, activeScene.id);
      onCreated(pack, pack.scenes[0]!.id);
      setConfirmDelete(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="scene-picker" aria-label="Scene selection">
      <div className="scene-picker-controls">
        <Select
          value={activeScene.id}
          onValueChange={(value) => {
            setError(null);
            setRenaming(false);
            setConfirmDelete(false);
            onSelect(value);
          }}
        >
          <SelectTrigger
            id="scene-picker-select"
            aria-label="Scene"
            title={`Scene · ${scenes.length}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {scenes.map((scene) => (
              <SelectItem key={scene.id} value={scene.id}>
                {scene.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          aria-label="New scene"
          title="New empty scene"
          onClick={newScene}
          disabled={busy}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
        <Menu>
          <MenuTrigger
            className="scene-picker-more"
            aria-label={`${activeScene.name} actions`}
            title="Scene actions"
            disabled={busy}
          >
            <MoreHorizontal size={16} />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem icon={<Copy size={16} />} onClick={() => void duplicate()}>
              Duplicate scene
            </MenuItem>
            <MenuItem
              icon={<Pencil size={16} />}
              onClick={() => {
                setDraft(activeScene.name);
                setError(null);
                setRenaming(true);
              }}
            >
              Rename scene…
            </MenuItem>
            <MenuItem
              icon={<Trash2 size={16} />}
              disabled={scenes.length <= 1}
              title={scenes.length <= 1 ? "Keep at least one scene" : undefined}
              onClick={() => {
                setRenaming(false);
                setConfirmDelete(true);
                setError(null);
              }}
            >
              Delete scene…
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {confirmDelete && (
        <div
          className="scene-picker-confirm"
          role="group"
          aria-label={`Confirm delete ${activeScene.name}`}
        >
          <p>Delete {activeScene.name}? Its captures will stay in the library.</p>
          <div>
            <button type="button" onClick={() => setConfirmDelete(false)} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="scene-picker-danger"
              onClick={() => void remove()}
              disabled={busy}
            >
              Delete scene
            </button>
          </div>
        </div>
      )}
      {renaming && (
        <form
          className="scene-picker-rename"
          onSubmit={(event) => {
            event.preventDefault();
            rename();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setRenaming(false);
              setError(null);
            }
          }}
        >
          <label htmlFor="scene-picker-name">Scene name</label>
          <div>
            <input
              id="scene-picker-name"
              autoFocus
              maxLength={80}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="submit"
              aria-label="Save scene name"
              title="Save"
              disabled={busy || !draft.trim()}
            >
              <Check size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Cancel rename"
              title="Cancel"
              onClick={() => {
                setRenaming(false);
                setError(null);
              }}
              disabled={busy}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="scene-picker-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
