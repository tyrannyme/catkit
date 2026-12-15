// The live traced viewport (viewport-live-*.ts) builds on modules that three-gpu-pathtracer
// and three-mesh-bvh ship without typings. These stubs type only what CatKit uses; node
// arguments stay loose, as CatKit's TSL graphs are (see tsl.ts).

declare module "three-gpu-pathtracer/src/webgpu/nodes/PathtracerBVHComputeData.js" {
  import type * as THREE from "three/webgpu";
  type Node = any;
  type StorageNode = Node & {
    value: THREE.StorageBufferAttribute;
    proxyNode?: { value: THREE.StorageBufferAttribute };
  };
  export class PathtracerBVHComputeData {
    constructor(
      root: THREE.Object3D | THREE.Object3D[],
      options?: { attributes?: Record<string, string> },
    );
    storage: Record<"nodes" | "transforms" | "index" | "attributes" | "materials", StorageNode>;
    structs: Record<string, Node>;
    fns: Record<string, Node>;
    textures: THREE.Texture[];
    textureAtlas: {
      texture: THREE.Texture;
      setTextures(renderer: THREE.WebGPURenderer, textures: THREE.Texture[]): void;
      dispose(): void;
    };
    update(): void;
    updateTransforms(): void;
    updateMaterials(): void;
    dispose(): void;
  }
}

declare module "three-gpu-pathtracer/src/webgpu/compute/ComputeKernel.js" {
  type Node = any;
  export class ComputeKernel {
    constructor(fn: Node, options?: { workgroupSize?: number[]; context?: object });
    kernel: Node;
    context: Record<string, unknown>;
    readonly workgroupSize: [number, number, number];
    set needsUpdate(value: boolean);
    setWorkgroupSize(x?: number, y?: number, z?: number): this;
    getDispatchSize(x?: number, y?: number, z?: number, target?: number[]): number[];
    defineUniformAccessors(parameters: Record<string, unknown>): void;
    dispose(): void;
  }
}

declare module "three-gpu-pathtracer/src/webgpu/EquirectHdrInfoNode.js" {
  import type * as THREE from "three/webgpu";
  type Node = any;
  export class EquirectHdrInfoNode {
    updateFrom(map: THREE.Texture): void;
    rotationNode: Node & { value: THREE.Matrix3 };
    intensityNode: Node & { value: number };
    totalSumNode: Node & { value: number };
    sampleColor: Node;
    sampleDir: Node;
    getDirPdf: Node;
    getWeight: Node;
    dispose(): void;
  }
}

declare module "three-gpu-pathtracer/src/webgpu/LightsInfoNode.js" {
  import type * as THREE from "three/webgpu";
  type Node = any;
  export class LightsInfoNode {
    updateFrom(renderer: THREE.WebGPURenderer, lights: THREE.Light[]): boolean;
    countNode: Node & { value: number };
    selectLight: Node;
    randomLightSample: Node;
    getLightsWeight: Node;
    getLightWeight: Node;
    dispose(): void;
  }
}

declare module "three-gpu-pathtracer/src/webgpu/materials/GltfCompliantMaterial.js" {
  import type * as THREE from "three/webgpu";
  type Node = any;
  export class GltfCompliantMaterial {
    init(renderer: THREE.WebGPURenderer): void;
    getData(): { bsdfSample: Node; bsdfEvalPdf: Node };
    turquinTexture: { dispose?(): void };
  }
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/random.wgsl.js" {
  type Node = any;
  export const rngInit: Node;
  export const rngNextBounce: Node;
  export const rand1: Node;
  export const rand2: Node;
  export const rand3: Node;
  export const RNG_INDEX_DIRECT_LIGHT_SAMPLE: number;
  export const RNG_INDEX_RUSSIAN_ROULETTE: number;
  export const RNG_INDEX_ALPHA_TEST: number;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/rand/bluedither.wgsl.js" {
  type Node = any;
  export const rngInit: Node;
  export const rngNextBounce: Node;
  export const rand1: Node;
  export const rand2: Node;
  export const rand3: Node;
  export const rand4: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/rand/sobol.wgsl.js" {
  type Node = any;
  export const rngInit: Node;
  export const rngNextBounce: Node;
  export const rand1: Node;
  export const rand2: Node;
  export const rand3: Node;
  export const rand4: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/rand/pcg.wgsl.js" {
  type Node = any;
  export const rngInit: Node;
  export const rngNextBounce: Node;
  export const rand1: Node;
  export const rand2: Node;
  export const rand3: Node;
  export const rand4: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/utils.wgsl.js" {
  type Node = any;
  export const clampPathContributionFunc: Node;
  export const offsetRayOriginFunc: Node;
  export const getBasisFromNormalFunc: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/sampling.wgsl.js" {
  type Node = any;
  export const misHeuristicFn: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/lights.wgsl.js" {
  type Node = any;
  export const ENVIRONMENT_LIGHT_TYPE: number;
  export const LIGHT_FAR_DISTANCE: number;
  export const LIGHT_EPSILON: number;
  export const isMISWeightLightFn: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/structs.wgsl.js" {
  type Node = any;
  export const lightRecordStruct: Node;
  export const surfaceRecordStruct: Node;
}

declare module "three-gpu-pathtracer/src/webgpu/nodes/material.wgsl.js" {
  type Node = any;
  export const transmissionAttenuationFunc: Node;
}

declare module "three-gpu-pathtracer/src/core/utils/GeometryPreparationUtils.js" {
  import type * as THREE from "three";
  export function setCommonAttributes(geometry: THREE.BufferGeometry, attributes: string[]): void;
}

declare module "three-gpu-pathtracer/src/core/utils/sceneUpdateUtils.js" {
  import type * as THREE from "three";
  export function getLights(scene: THREE.Object3D): THREE.Light[];
}

declare module "three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js" {
  type Node = any;
  export function wgslTagFn(tokens: TemplateStringsArray, ...args: unknown[]): Node;
  export function wgslTagCode(tokens: TemplateStringsArray, ...args: unknown[]): Node;
}

declare module "three-mesh-bvh/src/webgpu/nodes/NodeProxy.js" {
  type Node = any;
  export function proxy(property: string, object: object): Node;
  export function proxyFn(property: string, object: object): Node;
}

declare module "three-mesh-bvh/src/webgpu/tsl/structs.js" {
  type Node = any;
  export const rayStruct: Node;
}
