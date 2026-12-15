import * as THREE from "three/webgpu";
import { tsl } from "./tsl.ts";
import { ComputeKernel } from "three-gpu-pathtracer/src/webgpu/compute/ComputeKernel.js";
import { wgslTagFn } from "three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js";
import type { LiveGBuffer } from "./viewport-live-gbuffer.ts";
import { octDecodeFn, textureSize } from "./viewport-live-kernel.ts";
import {
  MOVING_HISTORY,
  MOVING_HISTORY_SPECULAR_MIN,
  NORMAL_COS_MIN,
  PLANE_DEPTH_SHARE,
  PLANE_FOOTPRINTS,
  SPECULAR_CLAMP_ROUGHNESS,
  SPECULAR_HISTORY_ROUGHNESS,
} from "./viewport-live-history.ts";

const { globalId, texture, textureStore, uniform, wgslFn } = tsl;

type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

/** One frame's demodulated lighting, at kernel resolution (rgba16f; a = first-bounce distance). */
export type LiveLighting = { diffuse: THREE.Texture; specular: THREE.Texture };

/**
 * Each kernel pixel's surface this frame, from the temporal pass (rgba32f): xyz = world
 * position of the G-buffer pixel it traced, w = `livePackSurface` of its face normal and
 * kind, or -1 where nothing is. The filter and the resolve's upsample are guided by it.
 */
export type LiveSurfaces = { surfaces: THREE.Texture };

export type LiveTemporalInput = LiveLighting & {
  gbuffer: LiveGBuffer;
  /** The G-buffer pixel each kernel pixel sampled: `pixel × stride + phase`. */
  stride: number;
  phase: [number, number];
  /** The camera as the G-buffer was drawn, view offset included. */
  camera: ViewCamera;
  /** The last live frame's projection × view, for reprojecting into its history. */
  previousViewProjection: THREE.Matrix4;
  /**
   * The camera is the last frame's (but for a still view's sub-pixel jitter): each pixel
   * keeps its own history, unvalidated and uncapped, so it is the plain mean of its frames.
   */
  still: boolean;
  /** At most this many frames of history carry into this one: 0 starts over. */
  carry: number;
};

/**
 * What the temporal pass keeps, per kernel pixel (rgba32f, so a still view's mean keeps
 * moving over thousands of frames):
 * - diffuse: rgb = mean demodulated diffuse light, a = frames in it
 * - specular: the same for specular
 * - moments: r, g = mean squared luminance of diffuse and specular, for variance (float:
 *   a luminance over 256 squared is past half float's range)
 * plus the surfaces (`LiveSurfaces`) the next frame validates against.
 */
export type LiveHistory = LiveSurfaces & {
  diffuse: THREE.Texture;
  specular: THREE.Texture;
  moments: THREE.Texture;
};

/**
 * A face normal and a surface kind (0 opaque dielectric, 1 metal, 2 transmissive) in one
 * float: 11 bits per octahedral coordinate and 2 for the kind, exact in an f32.
 */
export const packSurfaceFn = wgslFn(/* wgsl */ `
  fn livePackSurface( oct: vec2f, kind: u32 ) -> f32 {
    let q = vec2u( round( clamp( oct * 0.5 + 0.5, vec2f( 0.0 ), vec2f( 1.0 ) ) * 2047.0 ) );
    return f32( q.x + q.y * 2048u + kind * 4194304u );
  }
`);

/** The face normal of `livePackSurface`, and its kind in w. */
export const unpackSurfaceFn = wgslFn(
  /* wgsl */ `
  fn liveUnpackSurface( packed: f32 ) -> vec4f {
    let v = u32( packed );
    let oct = vec2f( f32( v & 2047u ), f32( ( v >> 11u ) & 2047u ) ) / 2047.0 * 2.0 - 1.0;
    return vec4f( liveOctDecode( oct ), f32( v >> 22u ) );
  }
`,
  [octDecodeFn],
);

/** A surface's kind from its G-buffer albedo and material: the lighting of kinds never mixes. */
export const surfaceKindFn = wgslFn(/* wgsl */ `
  fn liveSurfaceKind( gAlbedo: vec4f, gMaterial: vec4f ) -> u32 {
    if ( gAlbedo.a > 0.0 ) {
      return 2u;
    }
    return select( 0u, 1u, gMaterial.g > 0.5 );
  }
`);

/** The world position at a continuous full-resolution pixel coordinate (pixel i's centre at i + 0.5). */
export const reconstructAtFn = wgslFn(/* wgsl */ `
  fn liveReconstructAt( coord: vec2f, size: vec2u, viewZ: f32, invProj: mat4x4f, cameraWorld: mat4x4f, isOrtho: u32 ) -> vec3f {
    let ndc = vec2f( coord.x / f32( size.x ) * 2.0 - 1.0, 1.0 - coord.y / f32( size.y ) * 2.0 );
    let onRay = invProj * vec4f( ndc, 0.5, 1.0 );
    var viewPosition = onRay.xyz / onRay.w;
    if ( isOrtho != 0u ) {
      viewPosition.z = viewZ;
    } else {
      viewPosition *= viewZ / viewPosition.z;
    }
    return ( cameraWorld * vec4f( viewPosition, 1.0 ) ).xyz;
  }
`);

/** `sameSurface` in viewport-live-history.ts: same facing and plane. */
export const sameSurfaceFn = wgslFn(/* wgsl */ `
  fn liveSameSurface( position: vec3f, normal: vec3f, tolerance: f32, otherPosition: vec3f, otherNormal: vec3f ) -> bool {
    return dot( normal, otherNormal ) >= ${NORMAL_COS_MIN}
      && abs( dot( normal, otherPosition - position ) ) <= tolerance;
  }
`);

function historyTexture(name: string, type: THREE.TextureDataType, width = 1, height = 1) {
  const target = new THREE.StorageTexture(width, height);
  target.type = type;
  target.format = THREE.RGBAFormat;
  target.minFilter = target.magFilter = THREE.NearestFilter;
  target.generateMipmaps = false;
  target.name = name;
  return target;
}

function historySet(width = 1, height = 1): LiveHistory {
  return {
    diffuse: historyTexture("Live history diffuse", THREE.FloatType, width, height),
    specular: historyTexture("Live history specular", THREE.FloatType, width, height),
    moments: historyTexture("Live history moments", THREE.FloatType, width, height),
    surfaces: historyTexture("Live surfaces", THREE.FloatType, width, height),
  };
}

/**
 * Temporal accumulation of the kernel's lighting, at kernel resolution.
 *
 * Each kernel pixel stands for its block of `stride` × `stride` G-buffer pixels. Moving, it
 * reprojects the block's centre (at the traced pixel's depth) through the last frame's
 * projection × view, takes the 2 × 2 bilinear history texels that saw the same surface
 * (face normal within `NORMAL_COS_MIN`, on its plane), or failing that the matching texels
 * of the 3 × 3 around the nearest, and otherwise starts over (a disocclusion). Diffuse
 * keeps up to `MOVING_HISTORY` frames, specular fewer on smooth surfaces, and on
 * near-mirrors clamped to the current frame's 3 × 3 neighbourhood. Still, each pixel adds
 * to its own history with no cap, no validation and no clamp: the plain mean of its frames.
 */
export function createLiveTemporal(renderer: THREE.WebGPURenderer) {
  const sets = [historySet(), historySet()];
  let current = 0;
  let fresh = true;
  const params = {
    diffuse: texture(new THREE.Texture()),
    specular: texture(new THREE.Texture()),
    gNormal: texture(new THREE.Texture()),
    gAlbedo: texture(new THREE.Texture()),
    gMaterial: texture(new THREE.Texture()),
    gViewZ: texture(new THREE.Texture()),
    prevDiffuse: texture(sets[1]!.diffuse),
    prevSpecular: texture(sets[1]!.specular),
    prevMoments: texture(sets[1]!.moments),
    prevSurfaces: texture(sets[1]!.surfaces),
    outDiffuse: textureStore(sets[0]!.diffuse).toWriteOnly(),
    outSpecular: textureStore(sets[0]!.specular).toWriteOnly(),
    outMoments: textureStore(sets[0]!.moments).toWriteOnly(),
    outSurfaces: textureStore(sets[0]!.surfaces).toWriteOnly(),
    size: uniform(new THREE.Vector2()),
    fullSize: uniform(new THREE.Vector2()),
    stride: uniform(1, "uint"),
    phase: uniform(new THREE.Vector2()),
    invProj: uniform(new THREE.Matrix4()),
    cameraWorld: uniform(new THREE.Matrix4()),
    isOrtho: uniform(0, "uint"),
    pixelAngle: uniform(0),
    previousViewProjection: uniform(new THREE.Matrix4()),
    still: uniform(0, "uint"),
    carry: uniform(0),
    globalId,
  };
  const shader = wgslTagFn /* wgsl */ `
    fn temporal(
      globalId: vec3u,
      size: vec2u,
      fullSize: vec2u,
      stride: u32,
      phase: vec2u,
      invProj: mat4x4f,
      cameraWorld: mat4x4f,
      isOrtho: u32,
      pixelAngle: f32,
      previousViewProjection: mat4x4f,
      still: u32,
      carry: f32,
    ) -> void {
      if ( globalId.x >= size.x || globalId.y >= size.y ) {
        return;
      }
      let pixel = globalId.xy;
      let fullPixel = min( pixel * stride + phase, fullSize - vec2u( 1u ) );
      let viewZ = textureLoad( ${params.gViewZ}, fullPixel, 0 ).r;
      if ( viewZ == 0.0 ) {
        textureStore( ${params.outDiffuse}, pixel, vec4f( 0.0 ) );
        textureStore( ${params.outSpecular}, pixel, vec4f( 0.0 ) );
        textureStore( ${params.outMoments}, pixel, vec4f( 0.0 ) );
        textureStore( ${params.outSurfaces}, pixel, vec4f( 0.0, 0.0, 0.0, - 1.0 ) );
        return;
      }
      let gNormal = textureLoad( ${params.gNormal}, fullPixel, 0 );
      let gAlbedo = textureLoad( ${params.gAlbedo}, fullPixel, 0 );
      let gMaterial = textureLoad( ${params.gMaterial}, fullPixel, 0 );
      let normal = ${octDecodeFn}( gNormal.zw );
      let kind = ${surfaceKindFn}( gAlbedo, gMaterial );
      let position = ${reconstructAtFn}( vec2f( fullPixel ) + 0.5, fullSize, viewZ, invProj, cameraWorld, isOrtho );
      let footprint = pixelAngle * f32( stride ) * select( - viewZ, 1.0, isOrtho != 0u );
      let tolerance = ${PLANE_DEPTH_SHARE} * abs( viewZ ) + ${PLANE_FOOTPRINTS} * footprint;
      let lumaWeights = vec3f( 0.2126, 0.7152, 0.0722 );

      let currentDiffuse = textureLoad( ${params.diffuse}, pixel, 0 ).rgb;
      let currentSpecular = textureLoad( ${params.specular}, pixel, 0 ).rgb;

      // the history this pixel continues, as a weighted sum of the texels that saw this surface
      var sumDiffuse = vec4f( 0.0 );
      var sumSpecular = vec4f( 0.0 );
      var sumMoments = vec2f( 0.0 );
      var sumWeight = 0.0;
      if ( carry > 0.0 ) {
        if ( still != 0u ) {
          let surface = textureLoad( ${params.prevSurfaces}, pixel, 0 );
          if ( surface.w >= 0.0 ) {
            sumDiffuse = textureLoad( ${params.prevDiffuse}, pixel, 0 );
            sumSpecular = textureLoad( ${params.prevSpecular}, pixel, 0 );
            sumMoments = textureLoad( ${params.prevMoments}, pixel, 0 ).rg;
            sumWeight = 1.0;
          }
        } else {
          // the block's centre at the traced pixel's depth, where it was a frame ago
          let center = ${reconstructAtFn}( ( vec2f( pixel ) + 0.5 ) * f32( stride ), fullSize, viewZ, invProj, cameraWorld, isOrtho );
          let clip = previousViewProjection * vec4f( center, 1.0 );
          if ( clip.w > 0.0 ) {
            let ndc = clip.xy / clip.w;
            let full = vec2f( ( ndc.x * 0.5 + 0.5 ) * f32( fullSize.x ), ( 0.5 - ndc.y * 0.5 ) * f32( fullSize.y ) );
            let at = full / f32( stride ) - 0.5;
            let base = floor( at );
            let f = at - base;
            let limit = vec2i( size ) - vec2i( 1 );
            for ( var tap = 0u; tap < 4u; tap ++ ) {
              let offset = vec2i( i32( tap & 1u ), i32( tap >> 1u ) );
              let texel = vec2i( base ) + offset;
              if ( any( texel < vec2i( 0 ) ) || any( texel > limit ) ) {
                continue;
              }
              let surface = textureLoad( ${params.prevSurfaces}, texel, 0 );
              if ( surface.w < 0.0 ) {
                continue;
              }
              let other = ${unpackSurfaceFn}( surface.w );
              if ( u32( other.w ) != kind || ! ${sameSurfaceFn}( position, normal, tolerance, surface.xyz, other.xyz ) ) {
                continue;
              }
              let w = select( 1.0 - f.x, f.x, offset.x == 1 ) * select( 1.0 - f.y, f.y, offset.y == 1 );
              sumDiffuse += w * textureLoad( ${params.prevDiffuse}, texel, 0 );
              sumSpecular += w * textureLoad( ${params.prevSpecular}, texel, 0 );
              sumMoments += w * textureLoad( ${params.prevMoments}, texel, 0 ).rg;
              sumWeight += w;
            }
            // nothing bilinear matched: any match among the nine around the nearest texel
            if ( sumWeight < 1e-3 ) {
              sumDiffuse = vec4f( 0.0 );
              sumSpecular = vec4f( 0.0 );
              sumMoments = vec2f( 0.0 );
              sumWeight = 0.0;
              let nearest = vec2i( round( at ) );
              for ( var tap = 0u; tap < 9u; tap ++ ) {
                let texel = nearest + vec2i( i32( tap % 3u ) - 1, i32( tap / 3u ) - 1 );
                if ( any( texel < vec2i( 0 ) ) || any( texel > limit ) ) {
                  continue;
                }
                let surface = textureLoad( ${params.prevSurfaces}, texel, 0 );
                if ( surface.w < 0.0 ) {
                  continue;
                }
                let other = ${unpackSurfaceFn}( surface.w );
                if ( u32( other.w ) != kind || ! ${sameSurfaceFn}( position, normal, tolerance, surface.xyz, other.xyz ) ) {
                  continue;
                }
                sumDiffuse += textureLoad( ${params.prevDiffuse}, texel, 0 );
                sumSpecular += textureLoad( ${params.prevSpecular}, texel, 0 );
                sumMoments += textureLoad( ${params.prevMoments}, texel, 0 ).rg;
                sumWeight += 1.0;
              }
            }
          }
        }
      }

      var history = vec4f( 0.0 );
      var historySpecular = vec4f( 0.0 );
      var moments = vec2f( 0.0 );
      if ( sumWeight > 0.0 ) {
        history = sumDiffuse / sumWeight;
        historySpecular = sumSpecular / sumWeight;
        moments = sumMoments / sumWeight;
      }

      // frames of history kept: all of them while still, a cap while moving (accumulate in viewport-live-history.ts)
      let keptDiffuse = min( history.a, carry );
      let keptSpecular = min( historySpecular.a, carry );
      var countDiffuse = keptDiffuse + 1.0;
      var countSpecular = keptSpecular + 1.0;
      if ( still == 0u ) {
        let specularCap = mix( ${MOVING_HISTORY_SPECULAR_MIN}.0, ${MOVING_HISTORY}.0, saturate( gMaterial.r / ${SPECULAR_HISTORY_ROUGHNESS} ) );
        countDiffuse = min( countDiffuse, ${MOVING_HISTORY}.0 );
        countSpecular = min( countSpecular, specularCap );

        // reflections don't move with the surface: on near-mirrors keep the specular history
        // within the current frame's neighbourhood (YCoCg mean ± 1.25 σ over 3 × 3). Not on
        // rougher surfaces, whose one-sample neighbourhoods are mostly dark: there the clamp
        // pulled the history to black and darkened a 1,368-object village by 4 %.
        if ( keptSpecular > 0.0 && gMaterial.r < ${SPECULAR_CLAMP_ROUGHNESS} ) {
          var m1 = vec3f( 0.0 );
          var m2 = vec3f( 0.0 );
          let limit = vec2i( size ) - vec2i( 1 );
          for ( var tap = 0u; tap < 9u; tap ++ ) {
            let texel = clamp( vec2i( pixel ) + vec2i( i32( tap % 3u ) - 1, i32( tap / 3u ) - 1 ), vec2i( 0 ), limit );
            let c = textureLoad( ${params.specular}, texel, 0 ).rgb;
            let y = vec3f( 0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, - 0.25 * c.r + 0.5 * c.g - 0.25 * c.b );
            m1 += y;
            m2 += y * y;
          }
          m1 /= 9.0;
          let sigma = sqrt( max( m2 / 9.0 - m1 * m1, vec3f( 0.0 ) ) );
          let h = historySpecular.rgb;
          var y = vec3f( 0.25 * h.r + 0.5 * h.g + 0.25 * h.b, 0.5 * h.r - 0.5 * h.b, - 0.25 * h.r + 0.5 * h.g - 0.25 * h.b );
          y = clamp( y, m1 - 1.25 * sigma, m1 + 1.25 * sigma );
          historySpecular = vec4f( max( vec3f( y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z ), vec3f( 0.0 ) ), historySpecular.a );
        }
      }

      let alphaDiffuse = 1.0 / countDiffuse;
      let alphaSpecular = 1.0 / countSpecular;
      let lumDiffuse = dot( currentDiffuse, lumaWeights );
      let lumSpecular = dot( currentSpecular, lumaWeights );
      let diffuse = mix( history.rgb, currentDiffuse, alphaDiffuse );
      let specular = mix( historySpecular.rgb, currentSpecular, alphaSpecular );
      let nextMoments = vec2f(
        mix( moments.x, lumDiffuse * lumDiffuse, alphaDiffuse ),
        mix( moments.y, lumSpecular * lumSpecular, alphaSpecular ),
      );
      textureStore( ${params.outDiffuse}, pixel, vec4f( diffuse, countDiffuse ) );
      textureStore( ${params.outSpecular}, pixel, vec4f( specular, countSpecular ) );
      textureStore( ${params.outMoments}, pixel, vec4f( nextMoments, 0.0, 0.0 ) );
      textureStore( ${params.outSurfaces}, pixel, vec4f( position, ${packSurfaceFn}( gNormal.zw, kind ) ) );
    }
  `;
  const kernel = new ComputeKernel(shader(params), { workgroupSize: [8, 8, 1] });
  const dispatch: number[] = [];

  const setSize = (width: number, height: number) => {
    const now = textureSize(sets[0]!.diffuse);
    if (now.width === width && now.height === height) return;
    for (const set of sets) for (const target of Object.values(set)) target.dispose();
    sets[0] = historySet(width, height);
    sets[1] = historySet(width, height);
    fresh = true;
  };

  return {
    /** The history after the last run. */
    history: () => sets[current]!,
    run(input: LiveTemporalInput): LiveHistory {
      const { gbuffer, camera } = input;
      const low = textureSize(input.diffuse);
      setSize(low.width, low.height);
      const previous = sets[current]!;
      const next = sets[1 - current]!;
      params.diffuse.value = input.diffuse;
      params.specular.value = input.specular;
      params.gNormal.value = gbuffer.textures.gNormal;
      params.gAlbedo.value = gbuffer.textures.gAlbedo;
      params.gMaterial.value = gbuffer.textures.gMaterial;
      params.gViewZ.value = gbuffer.textures.viewZ;
      params.prevDiffuse.value = previous.diffuse;
      params.prevSpecular.value = previous.specular;
      params.prevMoments.value = previous.moments;
      params.prevSurfaces.value = previous.surfaces;
      params.outDiffuse.value = next.diffuse;
      params.outSpecular.value = next.specular;
      params.outMoments.value = next.moments;
      params.outSurfaces.value = next.surfaces;
      params.size.value.set(low.width, low.height);
      params.fullSize.value.set(gbuffer.width(), gbuffer.height());
      params.stride.value = input.stride;
      params.phase.value.set(...input.phase);
      params.invProj.value.copy(camera.projectionMatrixInverse);
      params.cameraWorld.value.copy(camera.matrixWorld);
      params.isOrtho.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
      params.pixelAngle.value = 2 / (camera.projectionMatrix.elements[5]! * gbuffer.height());
      params.previousViewProjection.value.copy(input.previousViewProjection);
      params.still.value = input.still ? 1 : 0;
      // A fresh history holds nothing to carry.
      params.carry.value = fresh ? 0 : Math.min(input.carry, 1e9);
      kernel.getDispatchSize(low.width, low.height, 1, dispatch);
      renderer.compute(kernel.kernel, dispatch);
      current = 1 - current;
      fresh = false;
      return next;
    },
    /** Down to one texel, until the next run sizes it again. */
    release() {
      setSize(1, 1);
    },
    /** Forget the history, as after a cut or a scene rebuild. */
    reset() {
      fresh = true;
    },
    dispose() {
      kernel.dispose();
      for (const set of sets) for (const target of Object.values(set)) target.dispose();
    },
  };
}

export type LiveTemporal = ReturnType<typeof createLiveTemporal>;
