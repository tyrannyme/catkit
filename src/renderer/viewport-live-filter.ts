import * as THREE from "three/webgpu";
import { tsl } from "./tsl.ts";
import { ComputeKernel } from "three-gpu-pathtracer/src/webgpu/compute/ComputeKernel.js";
import { wgslTagFn } from "three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js";
import type { LiveGBuffer } from "./viewport-live-gbuffer.ts";
import { textureSize } from "./viewport-live-kernel.ts";
import {
  sameSurfaceFn,
  unpackSurfaceFn,
  type LiveHistory,
  type LiveLighting,
} from "./viewport-live-temporal.ts";
import { LIGHT_MAX, PLANE_DEPTH_SHARE, PLANE_FOOTPRINTS } from "./viewport-live-history.ts";

const { globalId, texture, textureStore, uniform } = tsl;

type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export type LiveFilterInput = {
  history: LiveHistory;
  gbuffer: LiveGBuffer;
  stride: number;
  phase: [number, number];
  camera: ViewCamera;
};

/** À-trous steps, in kernel pixels: four 5 × 5 passes reach 30 pixels out. */
const STEPS = [1, 2, 4, 8];
/** Specular is filtered by the first two only, and not at all below this roughness. */
const SPECULAR_STEPS = 2;
const SPECULAR_ROUGHNESS_MIN = 0.1;
/** Below this many frames a pixel's variance comes from its neighbours rather than its moments. */
const SPATIAL_VARIANCE_FRAMES = 4;
/** Luminance edge-stopping: neighbours within this many standard deviations count. */
const SIGMA_LUMINANCE = 4;
const NORMAL_POWER = 128;

function filterTexture(name: string, width = 1, height = 1) {
  const target = new THREE.StorageTexture(width, height);
  target.type = THREE.HalfFloatType;
  target.format = THREE.RGBAFormat;
  target.minFilter = target.magFilter = THREE.NearestFilter;
  target.generateMipmaps = false;
  target.name = name;
  return target;
}

/** Shared by every pass: the camera's position, the world size of a kernel pixel at unit distance. */
const viewParams = () => ({
  cameraPosition: uniform(new THREE.Vector3()),
  isOrtho: uniform(0, "uint"),
  pixelAngle: uniform(0),
});

/**
 * The spatial filter: an edge-stopping à-trous filter (SVGF's) on the
 * temporal history's demodulated lighting, at kernel resolution.
 *
 * A first pass turns the history into lighting + variance of its mean: from the moments
 * over the frame count, or from the 3 × 3 neighbourhood where a pixel has fewer than
 * `SPATIAL_VARIANCE_FRAMES` frames. Then four 5 × 5 passes, each weighing a neighbour by
 * the B3 spline, the same face normal (power 128), the same surface kind, its distance
 * from this pixel's plane in pixel footprints, and its luminance within
 * `SIGMA_LUMINANCE` × the 3 × 3-blurred standard deviation. As a pixel's history grows the
 * variance of its mean falls and the luminance weight closes, so a still view's mean is
 * left as it is. Albedo stays out (the lighting is demodulated), so texture detail is never
 * blurred. It is a display filter: nothing it writes feeds back into the history.
 */
export function createLiveFilter(renderer: THREE.WebGPURenderer) {
  const textures = {
    diffuse: [filterTexture("Live filtered diffuse"), filterTexture("Live filtered diffuse")],
    specular: [filterTexture("Live filtered specular"), filterTexture("Live filtered specular")],
  };

  // The variance pass: history → slot 0.
  const prepare = {
    ...viewParams(),
    diffuse: texture(new THREE.Texture()),
    specular: texture(new THREE.Texture()),
    moments: texture(new THREE.Texture()),
    surfaces: texture(new THREE.Texture()),
    outDiffuse: textureStore(textures.diffuse[0]!).toWriteOnly(),
    outSpecular: textureStore(textures.specular[0]!).toWriteOnly(),
    size: uniform(new THREE.Vector2()),
    stride: uniform(1, "uint"),
    globalId,
  };
  const prepareShader = wgslTagFn /* wgsl */ `
    fn prepare( globalId: vec3u, size: vec2u, stride: u32, cameraPosition: vec3f, isOrtho: u32, pixelAngle: f32 ) -> void {
      if ( globalId.x >= size.x || globalId.y >= size.y ) {
        return;
      }
      let pixel = vec2i( globalId.xy );
      let surface = textureLoad( ${prepare.surfaces}, pixel, 0 );
      let diffuse = textureLoad( ${prepare.diffuse}, pixel, 0 );
      let specular = textureLoad( ${prepare.specular}, pixel, 0 );
      if ( surface.w < 0.0 ) {
        textureStore( ${prepare.outDiffuse}, pixel, vec4f( 0.0 ) );
        textureStore( ${prepare.outSpecular}, pixel, vec4f( 0.0 ) );
        return;
      }
      let lumaWeights = vec3f( 0.2126, 0.7152, 0.0722 );
      let lumDiffuse = dot( diffuse.rgb, lumaWeights );
      let lumSpecular = dot( specular.rgb, lumaWeights );
      let moments = textureLoad( ${prepare.moments}, pixel, 0 ).rg;
      var varDiffuse = max( moments.x - lumDiffuse * lumDiffuse, 0.0 ) / max( diffuse.a, 1.0 );
      var varSpecular = max( moments.y - lumSpecular * lumSpecular, 0.0 ) / max( specular.a, 1.0 );
      if ( diffuse.a < ${SPATIAL_VARIANCE_FRAMES}.0 ) {
        // too few frames for moments: the spread of the same surface's neighbours
        let center = ${unpackSurfaceFn}( surface.w );
        let distance = select( length( surface.xyz - cameraPosition ), 1.0, isOrtho != 0u );
        let footprint = pixelAngle * f32( stride ) * distance;
        let tolerance = ${PLANE_DEPTH_SHARE} * distance + ${PLANE_FOOTPRINTS} * footprint;
        var sum = vec2f( 0.0 );
        var sumSquares = vec2f( 0.0 );
        var count = 0.0;
        let limit = vec2i( size ) - vec2i( 1 );
        for ( var tap = 0u; tap < 9u; tap ++ ) {
          let texel = clamp( pixel + vec2i( i32( tap % 3u ) - 1, i32( tap / 3u ) - 1 ), vec2i( 0 ), limit );
          let other = textureLoad( ${prepare.surfaces}, texel, 0 );
          if ( other.w < 0.0 ) {
            continue;
          }
          let otherSurface = ${unpackSurfaceFn}( other.w );
          if ( otherSurface.w != center.w || ! ${sameSurfaceFn}( surface.xyz, center.xyz, tolerance, other.xyz, otherSurface.xyz ) ) {
            continue;
          }
          let l = vec2f(
            dot( textureLoad( ${prepare.diffuse}, texel, 0 ).rgb, lumaWeights ),
            dot( textureLoad( ${prepare.specular}, texel, 0 ).rgb, lumaWeights ),
          );
          sum += l;
          sumSquares += l * l;
          count += 1.0;
        }
        let mean = sum / count;
        let spread = max( sumSquares / count - mean * mean, vec2f( 0.0 ) );
        varDiffuse = spread.x;
        varSpecular = spread.y;
      }
      // half floats: a variance past 65504 would be Inf, and a neighbour weighed 0 times
      // Inf is NaN
      textureStore( ${prepare.outDiffuse}, pixel, vec4f( diffuse.rgb, min( varDiffuse, ${LIGHT_MAX}.0 ) ) );
      textureStore( ${prepare.outSpecular}, pixel, vec4f( specular.rgb, min( varSpecular, ${LIGHT_MAX}.0 ) ) );
    }
  `;
  const prepareKernel = new ComputeKernel(prepareShader(prepare), { workgroupSize: [8, 8, 1] });

  // One kernel per step, each with its own uniforms and its fixed source and target slot.
  const passes = STEPS.map((step, index) => {
    const from = index % 2;
    const to = 1 - from;
    const params = {
      ...viewParams(),
      diffuse: texture(textures.diffuse[from]!),
      specular: texture(textures.specular[from]!),
      surfaces: texture(new THREE.Texture()),
      gMaterial: texture(new THREE.Texture()),
      outDiffuse: textureStore(textures.diffuse[to]!).toWriteOnly(),
      outSpecular: textureStore(textures.specular[to]!).toWriteOnly(),
      size: uniform(new THREE.Vector2()),
      fullSize: uniform(new THREE.Vector2()),
      stride: uniform(1, "uint"),
      phase: uniform(new THREE.Vector2()),
      globalId,
    };
    const filterSpecular = index < SPECULAR_STEPS;
    const shader = wgslTagFn /* wgsl */ `
      fn atrous( globalId: vec3u, size: vec2u, fullSize: vec2u, stride: u32, phase: vec2u, cameraPosition: vec3f, isOrtho: u32, pixelAngle: f32 ) -> void {
        if ( globalId.x >= size.x || globalId.y >= size.y ) {
          return;
        }
        let pixel = vec2i( globalId.xy );
        let surface = textureLoad( ${params.surfaces}, pixel, 0 );
        let diffuse = textureLoad( ${params.diffuse}, pixel, 0 );
        let specular = textureLoad( ${params.specular}, pixel, 0 );
        if ( surface.w < 0.0 ) {
          textureStore( ${params.outDiffuse}, pixel, diffuse );
          textureStore( ${params.outSpecular}, pixel, specular );
          return;
        }
        let center = ${unpackSurfaceFn}( surface.w );
        let limit = vec2i( size ) - vec2i( 1 );
        let lumaWeights = vec3f( 0.2126, 0.7152, 0.0722 );

        // the variance this pixel's luminance weight uses, blurred 3 × 3
        var variance = vec2f( 0.0 );
        for ( var tap = 0u; tap < 9u; tap ++ ) {
          let offset = vec2i( i32( tap % 3u ) - 1, i32( tap / 3u ) - 1 );
          let texel = clamp( pixel + offset, vec2i( 0 ), limit );
          let k = select( 0.0625, 0.125, offset.x == 0 || offset.y == 0 ) * select( 1.0, 2.0, offset.x == 0 && offset.y == 0 );
          variance += k * vec2f( textureLoad( ${params.diffuse}, texel, 0 ).a, textureLoad( ${params.specular}, texel, 0 ).a );
        }
        let fullPixel = min( vec2u( pixel ) * stride + phase, fullSize - vec2u( 1u ) );
        let roughness = textureLoad( ${params.gMaterial}, fullPixel, 0 ).r;
        let specularOn = ${filterSpecular ? "true" : "false"} && roughness >= ${SPECULAR_ROUGHNESS_MIN};
        let sigmaDiffuse = ${SIGMA_LUMINANCE}.0 * sqrt( variance.x ) + 1e-4;
        let sigmaSpecular = ${SIGMA_LUMINANCE}.0 * saturate( roughness / 0.5 ) * sqrt( variance.y ) + 1e-4;
        let lumDiffuse = dot( diffuse.rgb, lumaWeights );
        let lumSpecular = dot( specular.rgb, lumaWeights );

        let distance = select( length( surface.xyz - cameraPosition ), 1.0, isOrtho != 0u );
        let footprint = pixelAngle * f32( stride ) * distance;

        var sumDiffuse = vec4f( 0.0 );
        var sumSpecular = vec4f( 0.0 );
        var weightDiffuse = 0.0;
        var weightSpecular = 0.0;
        var b3 = array<f32, 3>( 0.375, 0.25, 0.0625 );
        for ( var y = - 2; y <= 2; y ++ ) {
          for ( var x = - 2; x <= 2; x ++ ) {
            let texel = pixel + vec2i( x, y ) * ${step};
            if ( any( texel < vec2i( 0 ) ) || any( texel > limit ) ) {
              continue;
            }
            let other = textureLoad( ${params.surfaces}, texel, 0 );
            if ( other.w < 0.0 ) {
              continue;
            }
            let otherSurface = ${unpackSurfaceFn}( other.w );
            if ( otherSurface.w != center.w ) {
              continue;
            }
            let plane = abs( dot( center.xyz, other.xyz - surface.xyz ) );
            let reach = footprint * ${step}.0 * length( vec2f( f32( x ), f32( y ) ) ) + 1e-6;
            let geometry = b3[ abs( x ) ] * b3[ abs( y ) ]
              * pow( max( dot( center.xyz, otherSurface.xyz ), 0.0 ), ${NORMAL_POWER}.0 )
              * exp( - plane / reach );
            let d = textureLoad( ${params.diffuse}, texel, 0 );
            let wd = geometry * exp( - abs( dot( d.rgb, lumaWeights ) - lumDiffuse ) / sigmaDiffuse );
            sumDiffuse += vec4f( wd * d.rgb, wd * wd * d.a );
            weightDiffuse += wd;
            if ( specularOn ) {
              let s = textureLoad( ${params.specular}, texel, 0 );
              let ws = geometry * exp( - abs( dot( s.rgb, lumaWeights ) - lumSpecular ) / sigmaSpecular );
              sumSpecular += vec4f( ws * s.rgb, ws * ws * s.a );
              weightSpecular += ws;
            }
          }
        }
        // the centre always counts, with weight b3(0)²
        textureStore( ${params.outDiffuse}, pixel, vec4f( sumDiffuse.rgb / weightDiffuse, min( sumDiffuse.a / ( weightDiffuse * weightDiffuse ), ${LIGHT_MAX}.0 ) ) );
        if ( specularOn ) {
          textureStore( ${params.outSpecular}, pixel, vec4f( sumSpecular.rgb / weightSpecular, min( sumSpecular.a / ( weightSpecular * weightSpecular ), ${LIGHT_MAX}.0 ) ) );
        } else {
          textureStore( ${params.outSpecular}, pixel, specular );
        }
      }
    `;
    return { params, kernel: new ComputeKernel(shader(params), { workgroupSize: [8, 8, 1] }) };
  });
  const dispatch: number[] = [];
  const last = STEPS.length % 2;

  const setSize = (width: number, height: number) => {
    const now = textureSize(textures.diffuse[0]!);
    if (now.width === width && now.height === height) return;
    for (const key of ["diffuse", "specular"] as const)
      for (const slot of [0, 1]) {
        textures[key][slot]!.dispose();
        textures[key][slot] = filterTexture(textures[key][slot]!.name, width, height);
      }
    prepare.outDiffuse.value = textures.diffuse[0];
    prepare.outSpecular.value = textures.specular[0];
    passes.forEach(({ params }, index) => {
      const from = index % 2;
      params.diffuse.value = textures.diffuse[from];
      params.specular.value = textures.specular[from];
      params.outDiffuse.value = textures.diffuse[1 - from];
      params.outSpecular.value = textures.specular[1 - from];
    });
  };

  const setView = (params: ReturnType<typeof viewParams>, camera: ViewCamera, height: number) => {
    params.cameraPosition.value.setFromMatrixPosition(camera.matrixWorld);
    params.isOrtho.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
    params.pixelAngle.value = 2 / (camera.projectionMatrix.elements[5]! * height);
  };

  const output = (): LiveLighting => ({
    diffuse: textures.diffuse[last]!,
    specular: textures.specular[last]!,
  });

  return {
    /** The last run's result. */
    output,
    /** Down to one texel, until the next run sizes it again. */
    release() {
      setSize(1, 1);
    },
    /** Filtered lighting (rgba16f; a = variance), at the history's resolution. */
    run(input: LiveFilterInput): LiveLighting {
      const { history, gbuffer, camera } = input;
      const { width, height } = textureSize(history.diffuse);
      setSize(width, height);
      prepareKernel.getDispatchSize(width, height, 1, dispatch);
      setView(prepare, camera, gbuffer.height());
      prepare.diffuse.value = history.diffuse;
      prepare.specular.value = history.specular;
      prepare.moments.value = history.moments;
      prepare.surfaces.value = history.surfaces;
      prepare.size.value.set(width, height);
      prepare.stride.value = input.stride;
      renderer.compute(prepareKernel.kernel, dispatch);
      for (const { params, kernel } of passes) {
        setView(params, camera, gbuffer.height());
        params.surfaces.value = history.surfaces;
        params.gMaterial.value = gbuffer.textures.gMaterial;
        params.size.value.set(width, height);
        params.fullSize.value.set(gbuffer.width(), gbuffer.height());
        params.stride.value = input.stride;
        params.phase.value.set(...input.phase);
        renderer.compute(kernel.kernel, dispatch);
      }
      return output();
    },
    dispose() {
      prepareKernel.dispose();
      for (const { kernel } of passes) kernel.dispose();
      for (const key of ["diffuse", "specular"] as const)
        for (const target of textures[key]) target.dispose();
    },
  };
}

export type LiveFilter = ReturnType<typeof createLiveFilter>;
