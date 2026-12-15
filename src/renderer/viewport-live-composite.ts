import * as THREE from "three/webgpu";
import { tsl, type ShaderNode } from "./tsl.ts";
import { ComputeKernel } from "three-gpu-pathtracer/src/webgpu/compute/ComputeKernel.js";
import { wgslTagFn } from "three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js";
import type { LiveGBuffer } from "./viewport-live-gbuffer.ts";
import {
  sameSurfaceFn,
  surfaceKindFn,
  unpackSurfaceFn,
  type LiveLighting,
  type LiveSurfaces,
} from "./viewport-live-temporal.ts";
import { NORMAL_COS_MIN, PLANE_DEPTH_SHARE, PLANE_FOOTPRINTS } from "./viewport-live-history.ts";
import {
  diffuseAlbedoFn,
  finiteLightFn,
  octDecodeFn,
  reconstructFn,
  specularAlbedoFn,
  textureSize,
} from "./viewport-live-kernel.ts";

const {
  Fn,
  abs,
  exp,
  globalId,
  ivec2,
  max,
  mix,
  screenCoordinate,
  select,
  texture,
  textureLoad,
  textureStore,
  uniform,
  vec4,
} = tsl;

type Node = ShaderNode;
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

function accumulationTexture(name: string, type: THREE.TextureDataType, width = 1, height = 1) {
  const target = new THREE.StorageTexture(width, height);
  target.type = type;
  target.format = THREE.RGBAFormat;
  target.minFilter = target.magFilter = THREE.NearestFilter;
  target.generateMipmaps = false;
  target.name = name;
  return target;
}

/** A still view's plain mean: float, as it runs to thousands of frames and half floats stop moving. */
const rawTexture = (width = 1, height = 1) =>
  accumulationTexture("Live radiance", THREE.FloatType, width, height);
/** The filtered image, or its mean over a still view's first frames: display only. */
const filteredTexture = (width = 1, height = 1) =>
  accumulationTexture("Live filtered radiance", THREE.HalfFloatType, width, height);

export type LiveComposite = ReturnType<typeof createLiveComposite>;

export type LiveResolveInput = {
  /** The kernel's own lighting this frame, upsampled nearest into the plain mean. */
  raw: LiveLighting;
  /** Filtered lighting and the kernel pixels' surfaces, for the joint-bilateral upsample; null shows `raw`. */
  filtered: (LiveLighting & LiveSurfaces) | null;
  stride: number;
  phase: [number, number];
  /** The plain mean's weight for this frame (1 replaces it), or 0 to leave it alone. */
  rawWeight: number;
  /** The same for the filtered image. */
  filteredWeight: number;
  /** How much of what the composite draws is the plain mean rather than the filtered image. */
  rawShare: number;
};

/**
 * The live image's last steps, at the G-buffer's full resolution.
 *
 * The resolve (compute) puts each pixel's light back together: demodulated lighting times
 * this pixel's albedos, plus its own emission, with a = coverage, into two images.
 * - `raw` (rgba32f): the kernel's lighting, folded in with `rawWeight`: a still view's plain
 *   mean of its frames, as the progressive tracer would converge. Upsampled as the filtered
 *   image is when there is one (a still view), else nearest (a capture, at full resolution).
 * - `filtered` (rgba16f): the filtered lighting, upsampled joint-bilaterally (the 3 × 3
 *   kernel pixels around this one, by distance, kept only if they saw this pixel's surface:
 *   same kind, normal and plane; failing that, the same kind and normal; then the same
 *   kind; then any surface; then the nearest), folded in with `filteredWeight`.
 * The composite (a full-screen quad) draws `mix(filtered, raw, rawShare)` over the frame
 * target, premultiplied, with FogExp2 from the G-buffer's view depth, as the progressive
 * tracer's composite does.
 */
export function createLiveComposite(gbuffer: LiveGBuffer) {
  const raw = [rawTexture(), rawTexture()];
  const filtered = [filteredTexture(), filteredTexture()];
  let currentRaw = 0;
  let currentFiltered = 0;
  const params = {
    diffuse: texture(new THREE.Texture()),
    specular: texture(new THREE.Texture()),
    filteredDiffuse: texture(new THREE.Texture()),
    filteredSpecular: texture(new THREE.Texture()),
    surfaces: texture(new THREE.Texture()),
    gNormal: texture(gbuffer.textures.gNormal),
    gAlbedo: texture(gbuffer.textures.gAlbedo),
    gMaterial: texture(gbuffer.textures.gMaterial),
    gEmissive: texture(gbuffer.textures.gEmissive),
    gViewZ: texture(gbuffer.textures.viewZ),
    previousRaw: texture(raw[1]!),
    previousFiltered: texture(filtered[1]!),
    outRaw: textureStore(raw[0]!).toWriteOnly(),
    outFiltered: textureStore(filtered[0]!).toWriteOnly(),
    fullSize: uniform(new THREE.Vector2()),
    size: uniform(new THREE.Vector2()),
    stride: uniform(1, "uint"),
    phase: uniform(new THREE.Vector2()),
    rawWeight: uniform(1),
    filteredWeight: uniform(1),
    bilateral: uniform(0, "uint"),
    invProj: uniform(new THREE.Matrix4()),
    cameraWorld: uniform(new THREE.Matrix4()),
    isOrtho: uniform(0, "uint"),
    pixelAngle: uniform(0),
    globalId,
  };
  const shader = wgslTagFn /* wgsl */ `
    fn resolve(
      globalId: vec3u,
      fullSize: vec2u,
      size: vec2u,
      stride: u32,
      phase: vec2u,
      rawWeight: f32,
      filteredWeight: f32,
      bilateral: u32,
      invProj: mat4x4f,
      cameraWorld: mat4x4f,
      isOrtho: u32,
      pixelAngle: f32,
    ) -> void {
      if ( globalId.x >= fullSize.x || globalId.y >= fullSize.y ) {
        return;
      }
      let pixel = globalId.xy;
      let viewZ = textureLoad( ${params.gViewZ}, pixel, 0 ).r;
      var rawColor = vec4f( 0.0 );
      var filteredColor = vec4f( 0.0 );
      if ( viewZ != 0.0 ) {
        let low = min( pixel / stride, size - vec2u( 1u ) );
        let gAlbedo = textureLoad( ${params.gAlbedo}, pixel, 0 );
        let gMaterial = textureLoad( ${params.gMaterial}, pixel, 0 );
        let gNormal = textureLoad( ${params.gNormal}, pixel, 0 );
        let normal = ${octDecodeFn}( gNormal.xy );
        let surfacePoint = ${reconstructFn}( pixel, fullSize, viewZ, invProj, cameraWorld, isOrtho );
        let diffuseAlbedo = ${diffuseAlbedoFn}( gAlbedo, gMaterial );
        let specularAlbedo = ${specularAlbedoFn}( gAlbedo, gMaterial, dot( normal, surfacePoint[ 1 ] ) );
        let emission = vec3f( gMaterial.a, textureLoad( ${params.gEmissive}, pixel, 0 ).rg );
        let withRaw = rawWeight > 0.0 || bilateral == 0u;

        // the nearest kernel pixel: what each image falls back to
        var rawDiffuse = textureLoad( ${params.diffuse}, low, 0 ).rgb;
        var rawSpecular = textureLoad( ${params.specular}, low, 0 ).rgb;
        var sumDiffuse = rawDiffuse;
        var sumSpecular = rawSpecular;
        if ( bilateral != 0u ) {
          sumDiffuse = textureLoad( ${params.filteredDiffuse}, low, 0 ).rgb;
          sumSpecular = textureLoad( ${params.filteredSpecular}, low, 0 ).rgb;
        }
        if ( bilateral != 0u && stride > 1u ) {
          // the kernel pixels around this one by how surely they saw its surface, by
          // distance on their grid: the same kind, normal and plane (tier 3); failing those,
          // the same kind and normal (2); the same kind (1); any surface (0); the nearest.
          // Both images take the same pixels: the plain mean too, or a still view would put
          // one surface's light on its neighbour across every edge.
          let faceNormal = ${octDecodeFn}( gNormal.zw );
          let kind = f32( ${surfaceKindFn}( gAlbedo, gMaterial ) );
          let footprint = pixelAngle * f32( stride ) * select( - viewZ, 1.0, isOrtho != 0u );
          let tolerance = ${PLANE_DEPTH_SHARE} * abs( viewZ ) + ${PLANE_FOOTPRINTS} * footprint;
          let at = ( vec2f( pixel ) - vec2f( phase ) ) / f32( stride );
          let nearest = vec2i( round( at ) );
          let limit = vec2i( size ) - vec2i( 1 );
          var tierDiffuse = array<vec3f, 4>();
          var tierSpecular = array<vec3f, 4>();
          var tierRawDiffuse = array<vec3f, 4>();
          var tierRawSpecular = array<vec3f, 4>();
          var tierWeight = array<f32, 4>();
          for ( var tap = 0u; tap < 9u; tap ++ ) {
            let candidate = nearest + vec2i( i32( tap % 3u ) - 1, i32( tap / 3u ) - 1 );
            if ( any( candidate < vec2i( 0 ) ) || any( candidate > limit ) ) {
              continue;
            }
            let other = textureLoad( ${params.surfaces}, candidate, 0 );
            if ( other.w < 0.0 ) {
              continue;
            }
            let otherSurface = ${unpackSurfaceFn}( other.w );
            var tier = 0u;
            if ( otherSurface.w == kind ) {
              tier = 1u;
              if ( dot( faceNormal, otherSurface.xyz ) >= ${NORMAL_COS_MIN} ) {
                tier = select( 2u, 3u, ${sameSurfaceFn}( surfacePoint[ 0 ], faceNormal, tolerance, other.xyz, otherSurface.xyz ) );
              }
            }
            let d = abs( vec2f( candidate ) - at );
            let w = max( 1.0 - d.x, 0.0 ) * max( 1.0 - d.y, 0.0 ) + 1e-3;
            tierDiffuse[ tier ] += w * textureLoad( ${params.filteredDiffuse}, candidate, 0 ).rgb;
            tierSpecular[ tier ] += w * textureLoad( ${params.filteredSpecular}, candidate, 0 ).rgb;
            if ( withRaw ) {
              tierRawDiffuse[ tier ] += w * textureLoad( ${params.diffuse}, candidate, 0 ).rgb;
              tierRawSpecular[ tier ] += w * textureLoad( ${params.specular}, candidate, 0 ).rgb;
            }
            tierWeight[ tier ] += w;
          }
          for ( var tier = 3; tier >= 0; tier -- ) {
            let w = tierWeight[ tier ];
            if ( w > 0.0 ) {
              sumDiffuse = tierDiffuse[ tier ] / w;
              sumSpecular = tierSpecular[ tier ] / w;
              rawDiffuse = tierRawDiffuse[ tier ] / w;
              rawSpecular = tierRawSpecular[ tier ] / w;
              break;
            }
          }
        }
        if ( withRaw ) {
          rawColor = vec4f( diffuseAlbedo * rawDiffuse + specularAlbedo * rawSpecular + emission, 1.0 );
        }
        // stored in half floats: never past their range
        filteredColor = vec4f( ${finiteLightFn}( diffuseAlbedo * sumDiffuse + specularAlbedo * sumSpecular + emission ), 1.0 );
      }
      // a weight of 1 replaces the image: never multiply what was there by 0
      if ( rawWeight > 0.0 ) {
        let previous = textureLoad( ${params.previousRaw}, pixel, 0 );
        textureStore( ${params.outRaw}, pixel, select( mix( previous, rawColor, rawWeight ), rawColor, rawWeight >= 1.0 ) );
      }
      let previous = textureLoad( ${params.previousFiltered}, pixel, 0 );
      textureStore( ${params.outFiltered}, pixel, select( mix( previous, filteredColor, filteredWeight ), filteredColor, filteredWeight >= 1.0 ) );
    }
  `;
  const resolve = new ComputeKernel(shader(params), { workgroupSize: [8, 8, 1] });
  const dispatch: number[] = [];

  const uniforms = {
    opacity: uniform(1),
    rawShare: uniform(0),
    fogColor: uniform(new THREE.Color()),
    fogDensity: uniform(0),
  };
  const u = uniforms as unknown as Record<keyof typeof uniforms, Node>;
  const rawImage = texture(raw[0]!) as Node;
  const filteredImage = texture(filtered[0]!) as Node;
  const viewDepth = texture(gbuffer.textures.viewZ) as Node;
  /** Another image of the same size, such as OIDN's of the held capture, and that capture. */
  const otherImage = texture(new THREE.Texture()) as Node;
  const heldImage = texture(new THREE.Texture()) as Node;
  /** Draws `sample(pixel)` over the target, premultiplied, fogged by the G-buffer's depth. */
  const compositeMaterial = (sample: (pixel: Node) => Node) => {
    const material = new THREE.NodeMaterial();
    material.transparent = true;
    material.depthTest = false;
    material.depthWrite = false;
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    material.fragmentNode = Fn(() => {
      const pixel = ivec2(screenCoordinate.xy) as Node;
      const sampled = sample(pixel);
      const viewZ = (textureLoad(viewDepth, pixel) as Node).x;
      // FogExp2 as the raster materials apply it; the colour is premultiplied by coverage.
      const fog = exp(u.fogDensity.mul(u.fogDensity).mul(viewZ).mul(viewZ).negate()).oneMinus();
      const amount = select(u.fogDensity.greaterThan(0), fog, 0);
      const fogged = mix(sampled.rgb, u.fogColor.mul(sampled.a), amount);
      return vec4(fogged.mul(u.opacity), sampled.a.mul(u.opacity));
    })();
    return material;
  };
  // At the ends one image alone, so nothing in the other is multiplied by 0 (displayBlend).
  const material = compositeMaterial((pixel) => {
    const filtered = textureLoad(filteredImage, pixel) as Node;
    const raw = textureLoad(rawImage, pixel) as Node;
    return select(
      u.rawShare.greaterThanEqual(1),
      raw,
      select(u.rawShare.lessThanEqual(0), filtered, mix(filtered, raw, u.rawShare)),
    ) as Node;
  });
  // Coverage comes from the held image, and a colour that isn't finite falls back to it,
  // as the progressive tracer's denoised composite does.
  const otherMaterial = compositeMaterial((pixel) => {
    const other = textureLoad(otherImage, pixel) as Node;
    const held = textureLoad(heldImage, pixel) as Node;
    const largest = max(max(abs(other.r), abs(other.g)), abs(other.b));
    return vec4(select(largest.lessThan(65504), other.rgb, held.rgb), held.a) as Node;
  });
  const quad = new THREE.QuadMesh(material);

  return {
    width: () => textureSize(filtered[currentFiltered]!).width,
    height: () => textureSize(filtered[currentFiltered]!).height,
    setSize(width: number, height: number) {
      const now = textureSize(filtered[0]!);
      if (now.width === width && now.height === height) return;
      for (const index of [0, 1]) {
        raw[index]!.dispose();
        raw[index] = rawTexture(width, height);
        filtered[index]!.dispose();
        filtered[index] = filteredTexture(width, height);
      }
    },
    /** Resolve this frame's light into the plain mean and the filtered image. */
    run(renderer: THREE.WebGPURenderer, camera: ViewCamera, input: LiveResolveInput) {
      const width = gbuffer.width();
      const height = gbuffer.height();
      const nextRaw = input.rawWeight > 0 ? 1 - currentRaw : currentRaw;
      const nextFiltered = 1 - currentFiltered;
      params.diffuse.value = input.raw.diffuse;
      params.specular.value = input.raw.specular;
      params.bilateral.value = input.filtered ? 1 : 0;
      if (input.filtered) {
        params.filteredDiffuse.value = input.filtered.diffuse;
        params.filteredSpecular.value = input.filtered.specular;
        params.surfaces.value = input.filtered.surfaces;
      }
      params.previousRaw.value = raw[currentRaw]!;
      // Never the texture it reads, even when it doesn't write.
      params.outRaw.value = raw[1 - currentRaw]!;
      params.previousFiltered.value = filtered[currentFiltered]!;
      params.outFiltered.value = filtered[nextFiltered]!;
      params.fullSize.value.set(width, height);
      const low = textureSize(input.raw.diffuse);
      params.size.value.set(low.width, low.height);
      params.stride.value = input.stride;
      params.phase.value.set(...input.phase);
      params.rawWeight.value = input.rawWeight;
      params.filteredWeight.value = input.filteredWeight;
      params.invProj.value.copy(camera.projectionMatrixInverse);
      params.cameraWorld.value.copy(camera.matrixWorld);
      params.isOrtho.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
      params.pixelAngle.value = 2 / (camera.projectionMatrix.elements[5]! * height);
      uniforms.rawShare.value = input.rawShare;
      resolve.getDispatchSize(width, height, 1, dispatch);
      renderer.compute(resolve.kernel, dispatch);
      currentRaw = nextRaw;
      currentFiltered = nextFiltered;
    },
    /** Draw the image over the bound target. */
    draw(renderer: THREE.WebGPURenderer, opacity: number, fog: THREE.FogExp2 | null) {
      rawImage.value = raw[currentRaw]!;
      filteredImage.value = filtered[currentFiltered]!;
      uniforms.opacity.value = opacity;
      uniforms.fogDensity.value = fog?.density ?? 0;
      if (fog) uniforms.fogColor.value.copy(fog.color);
      quad.material = material;
      quad.render(renderer);
    },
    /** The plain mean and the filtered image as they are now (bench). */
    images: () => ({ raw: raw[currentRaw]!, filtered: filtered[currentFiltered]! }),
    /**
     * The image `draw` shows (the plain mean, or the filtered image when that is most of
     * it): rgb premultiplied by a = coverage, linear.
     */
    image: (): THREE.Texture =>
      uniforms.rawShare.value >= 0.5 ? raw[currentRaw]! : filtered[currentFiltered]!,
    /** Draw `image`, laid out as `image()` returns, over the bound target in place of this one's. */
    drawImage(renderer: THREE.WebGPURenderer, image: THREE.Texture, fog: THREE.FogExp2 | null) {
      otherImage.value = image;
      heldImage.value =
        uniforms.rawShare.value >= 0.5 ? raw[currentRaw]! : filtered[currentFiltered]!;
      uniforms.opacity.value = 1;
      uniforms.fogDensity.value = fog?.density ?? 0;
      if (fog) uniforms.fogColor.value.copy(fog.color);
      quad.material = otherMaterial;
      quad.render(renderer);
    },
    dispose() {
      resolve.dispose();
      material.dispose();
      otherMaterial.dispose();
      for (const target of [...raw, ...filtered]) target.dispose();
    },
  };
}
