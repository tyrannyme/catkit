// Run through the installed Vite renderer config; all assets and state are local fixtures.
import { createRef } from "react";
import { createRoot } from "react-dom/client";
import { StudioViewport, type ViewportHandle } from "../src/renderer/viewport.tsx";
import { usePlaygroundAgent } from "../src/renderer/playground-agent.ts";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";
import type {
  PlaygroundCommand,
  PlaygroundRequest,
  PlaygroundReply,
} from "../src/shared/playground-agent.ts";

const id = () => crypto.randomUUID();
const models = ["tree", "cart", "lantern"].map((name) => {
  const revision = {
    id: id(),
    path: `fixtures/${name}.glb`,
    source: "sample" as const,
    note: "Fixture",
    createdAt: "",
  };
  return {
    id: id(),
    name,
    brief: "",
    tags: [],
    status: "ready" as const,
    references: [],
    revisions: [revision],
    selectedRevisionId: revision.id,
  };
});
const scene: PlaygroundScene = {
  id: id(),
  name: "Demo",
  background: "cream",
  ground: "plain",
  lighting: "studio",
  camera: [6, 4, 8],
  objects: models.map((model, i) => ({
    id: id(),
    modelId: model.id,
    position: [(i - 1) * 2, 0, 0],
    rotation: [0, 0, 0],
    scale: 1,
  })),
};
const pack: Pack = {
  schemaVersion: 1,
  id: id(),
  name: "Browser test",
  sample: true,
  createdAt: "",
  updatedAt: "",
  styleNotes: "",
  references: [],
  models,
  scenes: [scene],
  captures: [],
};
const viewport = createRef<ViewportHandle>();
const noOp = () => {};
let onRequest: ((request: PlaygroundRequest) => void) | undefined;
let onCancel: ((requestId: string) => void) | undefined;
const replies = new Map<string, (reply: PlaygroundReply) => void>();
Object.assign(window, {
  catkit: {
    async getPackText() {
      return JSON.stringify(pack);
    },
    onPlaygroundRequest(callback) {
      onRequest = callback;
      return () => {
        onRequest = undefined;
      };
    },
    onPlaygroundCancel(callback) {
      onCancel = callback;
      return () => {
        onCancel = undefined;
      };
    },
    replyPlayground(requestId, reply) {
      replies.get(requestId)?.(reply);
      replies.delete(requestId);
    },
    async readAssetBytes(_packId: string, path: string) {
      const response = await fetch(`/${path}`);
      if (!response.ok) throw new Error(`Fixture load failed: ${path}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  } satisfies Partial<typeof window.catkit>,
});
function Fixture() {
  usePlaygroundAgent(pack.id, viewport, noOp, noOp);
  return (
    <div style={{ width: 1100, height: 700, display: "flex" }}>
      <StudioViewport
        ref={viewport}
        pack={pack}
        scene={scene}
        mode="playground"
        model={undefined}
        selectedObjectIds={[scene.objects[0]!.id]}
        draggingModelId={null}
        canUndo={false}
        canRedo={false}
        onUndo={noOp}
        onRedo={noOp}
        onDelete={noOp}
        onPick={noOp}
        onTransform={async () => {}}
        onDropModel={noOp}
        onDropFile={noOp}
      />
    </div>
  );
}
createRoot(document.getElementById("test-root")!).render(<Fixture />);
Object.assign(window, {
  playgroundTest: {
    pack,
    scene,
    execute(command: PlaygroundCommand, targetScene = scene, signal?: AbortSignal) {
      if (!viewport.current) throw new Error("Fixture viewport has not mounted.");
      return viewport.current.playground(pack, targetScene, command, signal);
    },
    send(command: PlaygroundCommand, cancel: boolean | number = false) {
      if (!onRequest) throw new Error("Fixture bridge not mounted.");
      const requestId = id();
      const result = new Promise<PlaygroundReply>((resolve) => replies.set(requestId, resolve));
      onRequest({ requestId, packId: pack.id, sceneId: scene.id, command });
      if (typeof cancel === "number") setTimeout(() => onCancel?.(requestId), cancel);
      else if (cancel) onCancel?.(requestId);
      return result;
    },
  },
});
