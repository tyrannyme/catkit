import * as THREE from "three/webgpu";
import { tsl } from "./tsl.ts";
import { ComputeKernel } from "three-gpu-pathtracer/src/webgpu/compute/ComputeKernel.js";
import * as RANDOM_BLUE_DITHER from "three-gpu-pathtracer/src/webgpu/nodes/rand/bluedither.wgsl.js";
import {
  rand1,
  rand2,
  rand3,
  rngInit,
  rngNextBounce,
  RNG_INDEX_ALPHA_TEST,
  RNG_INDEX_DIRECT_LIGHT_SAMPLE,
  RNG_INDEX_RUSSIAN_ROULETTE,
} from "three-gpu-pathtracer/src/webgpu/nodes/random.wgsl.js";
import {
  clampPathContributionFunc,
  getBasisFromNormalFunc,
  offsetRayOriginFunc,
} from "three-gpu-pathtracer/src/webgpu/nodes/utils.wgsl.js";
import { misHeuristicFn } from "three-gpu-pathtracer/src/webgpu/nodes/sampling.wgsl.js";
import {
  ENVIRONMENT_LIGHT_TYPE,
  isMISWeightLightFn,
  LIGHT_EPSILON,
  LIGHT_FAR_DISTANCE,
} from "three-gpu-pathtracer/src/webgpu/nodes/lights.wgsl.js";
import { lightRecordStruct } from "three-gpu-pathtracer/src/webgpu/nodes/structs.wgsl.js";
import { transmissionAttenuationFunc } from "three-gpu-pathtracer/src/webgpu/nodes/material.wgsl.js";
import { wgslTagCode, wgslTagFn } from "three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js";
import { proxy, proxyFn } from "three-mesh-bvh/src/webgpu/nodes/NodeProxy.js";
import { rayStruct } from "three-mesh-bvh/src/webgpu/tsl/structs.js";
import type { LiveGBuffer } from "./viewport-live-gbuffer.ts";
import type { LiveScene } from "./viewport-live-scene.ts";
import { LIGHT_MAX } from "./viewport-live-history.ts";

const { globalId, storage, texture, textureStore, uniform, wgslFn } = tsl;

/** RNG dimensions for the sun's cone sample and the choice of light; the library uses 0–7 and 50. */
const RNG_INDEX_SUN_SAMPLE = 20;
const RNG_INDEX_LIGHT_CHOICE = 21;

/** Octahedral decoding, the inverse of `octEncode` in viewport-live-gbuffer.ts. */
export const octDecodeFn = wgslFn(/* wgsl */ `
  fn liveOctDecode( e: vec2f ) -> vec3f {
    var n = vec3f( e.xy, 1.0 - abs( e.x ) - abs( e.y ) );
    let t = max( - n.z, 0.0 );
    n.x += select( t, - t, n.x >= 0.0 );
    n.y += select( t, - t, n.y >= 0.0 );
    return normalize( n );
  }
`);

/** The IOR packed into gMaterial.b above the two flag bits, in hundredths above 1. */
export const materialIorFn = wgslFn(/* wgsl */ `
  fn liveMaterialIor( gMaterial: vec4f ) -> f32 {
    return 1.0 + f32( u32( round( gMaterial.b ) ) >> 2u ) / 100.0;
  }
`);

/**
 * What the diffuse lighting is divided by in the kernel and multiplied back by in the
 * resolve: the base colour left to the diffuse lobe. Both must use this one function.
 */
export const diffuseAlbedoFn = wgslFn(/* wgsl */ `
  fn liveDiffuseAlbedo( gAlbedo: vec4f, gMaterial: vec4f ) -> vec3f {
    return max( gAlbedo.rgb * ( 1.0 - gMaterial.g ) * ( 1.0 - gAlbedo.a ), vec3f( 1e-3 ) );
  }
`);

/**
 * The same for specular lighting: Karis' split-sum approximation of the GGX
 * directional albedo, and 1 for glass, whose light is all specular.
 */
export const specularAlbedoFn = wgslFn(
  /* wgsl */ `
  fn liveSpecularAlbedo( gAlbedo: vec4f, gMaterial: vec4f, NdotV: f32 ) -> vec3f {
    if ( gAlbedo.a > 0.0 ) {
      return vec3f( 1.0 );
    }
    let ior = liveMaterialIor( gMaterial );
    let f0Dielectric = pow( ( ior - 1.0 ) / ( ior + 1.0 ), 2.0 );
    let f0 = mix( vec3f( f0Dielectric ), gAlbedo.rgb, gMaterial.g );
    let c0 = vec4f( - 1.0, - 0.0275, - 0.572, 0.022 );
    let c1 = vec4f( 1.0, 0.0425, 1.04, - 0.04 );
    let r = gMaterial.r * c0 + c1;
    let a004 = min( r.x * r.x, exp2( - 9.28 * max( NdotV, 0.0 ) ) ) * r.x + r.y;
    let ab = vec2f( - 1.04, 1.04 ) * a004 + r.zw;
    return max( f0 * ab.x + ab.y, vec3f( 1e-3 ) );
  }
`,
  [materialIorFn],
);

/** The world position and the direction to the camera of a G-buffer pixel. */
export const reconstructFn = wgslFn(/* wgsl */ `
  fn liveReconstruct( pixel: vec2u, size: vec2u, viewZ: f32, invProj: mat4x4f, cameraWorld: mat4x4f, isOrtho: u32 ) -> mat2x3f {
    let ndc = vec2f(
      ( f32( pixel.x ) + 0.5 ) / f32( size.x ) * 2.0 - 1.0,
      1.0 - ( f32( pixel.y ) + 0.5 ) / f32( size.y ) * 2.0,
    );
    let onRay = invProj * vec4f( ndc, 0.5, 1.0 );
    var viewPosition = onRay.xyz / onRay.w;
    if ( isOrtho != 0u ) {
      viewPosition.z = viewZ;
    } else {
      viewPosition *= viewZ / viewPosition.z;
    }
    let position = ( cameraWorld * vec4f( viewPosition, 1.0 ) ).xyz;
    let toCamera = select( normalize( cameraWorld[ 3 ].xyz - position ), normalize( cameraWorld[ 2 ].xyz ), isOrtho != 0u );
    return mat2x3f( position, toCamera );
  }
`);

/**
 * Light as the live trace stores it: finite, at least 0 and at most `LIGHT_MAX`, so it fits
 * a half float. NaN becomes 0 and anything brighter (Inf included) `LIGHT_MAX`, as
 * `finiteLight` in viewport-live-history.ts. Every stage writes its light through this.
 */
export const finiteLightFn = wgslFn(/* wgsl */ `
  fn liveFiniteLight( light: vec3f ) -> vec3f {
    let bright = select( vec3f( 0.0 ), vec3f( ${LIGHT_MAX}.0 ), light > vec3f( ${LIGHT_MAX}.0 ) );
    return select( bright, light, ( light >= vec3f( 0.0 ) ) & ( light <= vec3f( ${LIGHT_MAX}.0 ) ) );
  }
`);

/** A texture's size; three types `image` loosely. */
export function textureSize(texture: THREE.Texture): { width: number; height: number } {
  return texture.image as { width: number; height: number };
}

/** One kernel-resolution output texture: half float, written by the kernel only. */
function lightingTexture(name: string, width = 1, height = 1) {
  const target = new THREE.StorageTexture(width, height);
  target.type = THREE.HalfFloatType;
  target.format = THREE.RGBAFormat;
  target.minFilter = target.magFilter = THREE.NearestFilter;
  target.generateMipmaps = false;
  target.name = name;
  return target;
}

export type LiveKernelSettings = {
  /** Path vertices, as the library's `maxBounces`: the G-buffer surface counts as the first. */
  bounces: number;
  /** Cycles' Clamp Indirect, in linear radiance; 0 turns it off. */
  clampIndirect: number;
  /** Sample index: a still view's frame count, so successive frames stratify. */
  seed: number;
  /** False leaves the sun out, to measure what it costs. */
  sun?: boolean;
  /**
   * What to trace, for the bench: 1 the first vertex's light samples, 2 the bounce ray and
   * the surface it finds, 4 the light samples there. 7, all of it, is the default.
   */
  parts?: number;
  /** How far rays leave the G-buffer surface, in pixel footprints (bench; 1.5 by default). */
  originPush?: number;
};

export type LiveKernel = ReturnType<typeof createLiveKernel>;

/**
 * The live trace's megakernel: one thread per kernel pixel, which takes its surface from
 * the G-buffer instead of a camera ray, then traces one path as the library's
 * PathTracerMegaKernel does, with its BVH, materials, sky and lights. Parts of the kernel
 * are adapted from that one (MIT, Copyright (c) 2021 Garrett Johnson). Every path vertex
 * samples the sun directly (a shadow ray to a point in its cone) and one more light, the
 * sky or a point or spot light, chosen as the library chooses them.
 *
 * Outputs, at kernel resolution (the G-buffer's size divided by `stride`):
 * - `diffuse` rgba16f: rgb = diffuse lighting at the G-buffer surface divided by
 *   `liveDiffuseAlbedo`, a = distance to the first bounce's hit.
 * - `specular` rgba16f: rgb = everything else divided by `liveSpecularAlbedo`, a = the same.
 * The G-buffer surface's own emission is in neither; the resolve adds it.
 */
export function createLiveKernel(
  gbuffer: LiveGBuffer,
  /** Count what each frame does into `counters` (for the bench): a slower kernel. */
  { countRays = false } = {},
) {
  // [0] pixels traced, [1] shadow rays, [3] bounce rays, [4] their hits
  const counters = countRays
    ? storage(new THREE.StorageBufferAttribute(new Uint32Array(8), 1), "uint", 8).toAtomic()
    : null;
  const count = (index: number) =>
    counters ? wgslTagCode /* wgsl */ `atomicAdd( &${counters}[ ${index} ], 1u );` : "";
  const outputs = {
    diffuse: lightingTexture("Live diffuse"),
    specular: lightingTexture("Live specular"),
  };
  const params = {
    bvhData: { value: null as unknown },
    material: { value: null as unknown },
    envInfo: { value: null as unknown },
    lightsInfo: { value: null as unknown },

    gNormal: texture(gbuffer.textures.gNormal),
    gAlbedo: texture(gbuffer.textures.gAlbedo),
    gMaterial: texture(gbuffer.textures.gMaterial),
    gViewZ: texture(gbuffer.textures.viewZ),
    outDiffuse: textureStore(outputs.diffuse).toWriteOnly(),
    outSpecular: textureStore(outputs.specular).toWriteOnly(),

    size: uniform(new THREE.Vector2()),
    fullSize: uniform(new THREE.Vector2()),
    stride: uniform(1, "uint"),
    phase: uniform(new THREE.Vector2()),
    seed: uniform(0, "uint"),
    maxBounces: uniform(2, "uint"),
    parts: uniform(7, "uint"),
    maxTransparentBounces: uniform(8, "uint"),
    clampIndirect: uniform(1.5),
    // As the progressive tracer's filterGlossyFactor, so the still image converges to the same light.
    filterGlossy: uniform(0.5),
    invProj: uniform(new THREE.Matrix4()),
    cameraWorld: uniform(new THREE.Matrix4()),
    isOrtho: uniform(0, "uint"),
    pixelAngle: uniform(0),
    originPush: uniform(1.5),
    sunDir: uniform(new THREE.Vector3(0, 1, 0)),
    sunCosMax: uniform(1),
    sunRadiance: uniform(new THREE.Vector3()),

    globalId,
  };

  const raycastOutput = proxy("bvhData.value.fns.raycastFirstHit.outputType", params);
  const raycastFirstHitFn = proxyFn("bvhData.value.fns.raycastFirstHit", params);
  const raycastShadowFn = proxyFn("bvhData.value.fns.raycastShadow", params);
  const sampleTrianglePointFn = proxyFn("bvhData.value.fns.sampleTrianglePoint", params);
  const getSurfaceRecordFn = proxyFn("bvhData.value.fns.getSurfaceRecord", params);
  const materialStruct = proxy("bvhData.value.structs.material", params);
  const attributesStruct = proxy("bvhData.value.structs.attributes", params);
  const bsdfSampleFn = proxyFn("material.value.bsdfSample", params);
  const bsdfEvalPdfFn = proxyFn("material.value.bsdfEvalPdf", params);
  const envTotalSumNode = proxy("envInfo.value.totalSumNode", params);
  const envIntensityNode = proxy("envInfo.value.intensityNode", params);
  const sampleEnvColor = proxy("envInfo.value.sampleColor", params);
  const sampleEnvDir = proxy("envInfo.value.sampleDir", params);
  const getEnvDirPdf = proxy("envInfo.value.getDirPdf", params);
  const getEnvWeight = proxy("envInfo.value.getWeight", params);
  const lightsCountNode = proxy("lightsInfo.value.countNode", params);
  const randomLightSampleFn = proxyFn("lightsInfo.value.randomLightSample", params);
  const getLightsWeightFn = proxyFn("lightsInfo.value.getLightsWeight", params);
  const selectLightFn = proxyFn("lightsInfo.value.selectLight", params);

  const shader = wgslTagFn /* wgsl */ `
    fn compute(
      globalId: vec3u,
      size: vec2u,
      fullSize: vec2u,
      stride: u32,
      phase: vec2u,
      seed: u32,
      maxBounces: u32,
      parts: u32,
      maxTransparentBounces: u32,
      clampIndirect: f32,
      filterGlossy: f32,
      invProj: mat4x4f,
      cameraWorld: mat4x4f,
      isOrtho: u32,
      pixelAngle: f32,
      originPush: f32,
      sunDir: vec3f,
      sunCosMax: f32,
      sunRadiance: vec3f,
    ) -> void {

      let transforms = &${proxy("bvhData.value.storage.transforms", params)};
      let materials = &${proxy("bvhData.value.storage.materials", params)};

      if ( globalId.x >= size.x || globalId.y >= size.y ) {
        return;
      }
      let pixel = globalId.xy;
      let fullPixel = min( pixel * stride + phase, fullSize - vec2u( 1u ) );

      let viewZ = textureLoad( ${params.gViewZ}, fullPixel, 0 ).r;
      if ( viewZ == 0.0 ) {
        textureStore( ${params.outDiffuse}, pixel, vec4f( 0.0 ) );
        textureStore( ${params.outSpecular}, pixel, vec4f( 0.0 ) );
        return;
      }
      ${count(0)}

      // the G-buffer surface
      let surfacePoint = ${reconstructFn}( fullPixel, fullSize, viewZ, invProj, cameraWorld, isOrtho );
      let gNormal = textureLoad( ${params.gNormal}, fullPixel, 0 );
      let gAlbedo = textureLoad( ${params.gAlbedo}, fullPixel, 0 );
      let gMaterial = textureLoad( ${params.gMaterial}, fullPixel, 0 );
      let flags = u32( round( gMaterial.b ) ) & 3u;
      let side = select( 1.0, - 1.0, ( flags & 2u ) != 0u );
      let shadingNormal = ${octDecodeFn}( gNormal.xy );
      let faceNormal = ${octDecodeFn}( gNormal.zw );
      let albedo = gAlbedo.rgb;
      let toCamera = surfacePoint[ 1 ];

      // A Material for the library's getSurfaceRecord, so the first vertex shades exactly as
      // a traced hit with the same values would. Unset maps must be -1, not zero.
      var gMat: ${materialStruct};
      gMat.color = albedo;
      gMat.roughness = gMaterial.r;
      gMat.metalness = gMaterial.g;
      gMat.transmission = gAlbedo.a;
      gMat.ior = ${materialIorFn}( gMaterial );
      gMat.thinWall = select( 0, 1, ( flags & 1u ) != 0u );
      gMat.opacity = 1.0;
      gMat.specularColor = vec3f( 1.0 );
      gMat.specularIntensity = 1.0;
      gMat.attenuationColor = vec3f( 1.0 );
      gMat.attenuationDistance = 1e30;
      gMat.castShadow = 1;
      gMat.normalScale = vec2f( 1.0 );
      gMat.map = - 1; gMat.metalnessMap = - 1; gMat.roughnessMap = - 1; gMat.transmissionMap = - 1;
      gMat.emissiveMap = - 1; gMat.normalMap = - 1; gMat.clearcoatMap = - 1; gMat.clearcoatNormalMap = - 1;
      gMat.clearcoatRoughnessMap = - 1; gMat.iridescenceMap = - 1; gMat.iridescenceThicknessMap = - 1;
      gMat.specularColorMap = - 1; gMat.specularIntensityMap = - 1; gMat.alphaMap = - 1;
      gMat.sheenColorMap = - 1; gMat.sheenRoughnessMap = - 1; gMat.anisotropyMap = - 1;
      var gVertex: ${attributesStruct};
      gVertex.position = vec4f( surfacePoint[ 0 ], 1.0 );
      gVertex.normal = vec4f( shadingNormal * side, 0.0 );

      ${rngInit}( fullPixel, seed, 0u );

      // the lighting is split into diffuse and specular at the first vertex, by the share the
      // diffuse lobe has of the sampled direction, and divided by each one's albedo at the end
      let diffuseAlbedo = ${diffuseAlbedoFn}( gAlbedo, gMaterial );
      let specularAlbedo = ${specularAlbedoFn}( gAlbedo, gMaterial, dot( shadingNormal, toCamera ) );
      let lambert = albedo * ( 1.0 - gMaterial.g ) * ( 1.0 - gAlbedo.a ) / 3.14159265;
      var diffuseLight = vec3f( 0.0 );
      var specularLight = vec3f( 0.0 );
      var pathShare = vec3f( 1.0 );
      var hitDistance = 65504.0;

      // the G-buffer surface lies within a pixel of the traced one, which may be a different
      // level of detail: rays leave it from a little further out
      let footprint = pixelAngle * select( - viewZ, 1.0, isOrtho != 0u ) * originPush;

      let envActive = ${envTotalSumNode} > 0.0 && ${envIntensityNode} > 0.0;
      let lightsCount = ${lightsCountNode};
      var envWeight = 0.0;
      if ( envActive ) {
        envWeight = ${getEnvWeight}();
      }
      let sunActive = max( max( sunRadiance.r, sunRadiance.g ), sunRadiance.b ) > 0.0;
      let sunPdf = 1.0 / ( 2.0 * 3.14159265 * max( 1.0 - sunCosMax, 1e-9 ) );
      let sunBasis = ${getBasisFromNormalFunc}( sunDir );

      var surface = ${getSurfaceRecordFn}( gMat, gVertex, side, faceNormal, toCamera, 0.0 );
      var position = surfacePoint[ 0 ];
      var geometryNormal = faceNormal;
      var view = toCamera;
      let push0 = footprint;
      var throughput = vec3f( 1.0 );
      var bsdfPdf = 1.0;
      // the chance that the vertex a ray left sampled the sun, and the other lights, for MIS
      var sunChance = 1.0;
      var lightChance = 1.0;
      var minPdf = 1.0;
      // where the ray left, unpushed: selectLight weighed the lights there
      var rayFrom = surfacePoint[ 0 ];
      var transparentBounce = 0u;
      var ray: ${rayStruct};

      for ( var bounce = 0u; bounce < maxBounces; bounce ++ ) {

        if ( bounce > 0u ) {

          // Cleared by hand: declared in the loop, it was found holding the last cast's hit,
          // and the traversal then skipped every surface beyond it.
          var hit: ${raycastOutput};
          hit.didHit = false;
          ${count(3)}
          let didHit = ${raycastFirstHitFn}( ray, &hit );
          if ( bounce == 1u && didHit && transparentBounce == 0u ) {
            hitDistance = min( hit.dist, 65504.0 );
          }

          if ( ! didHit ) {

            // the sky and the sun, weighed against the light samples that could have found them
            var found = vec3f( 0.0 );
            if ( envActive ) {
              let lightTotalWeight = ${getLightsWeightFn}( rayFrom ) + envWeight;
              let envPdf = ${getEnvDirPdf}( ray.direction ) * envWeight / lightTotalWeight * lightChance;
              found += ${sampleEnvColor}( ray.direction ).rgb * ${misHeuristicFn}( bsdfPdf, envPdf );
            }
            if ( sunActive && dot( ray.direction, sunDir ) >= sunCosMax ) {
              found += sunRadiance * ${misHeuristicFn}( bsdfPdf, sunPdf * sunChance );
            }
            let contribution = ${clampPathContributionFunc}( found * throughput, bounce, 0.0, clampIndirect );
            diffuseLight += contribution * pathShare;
            specularLight += contribution * ( 1.0 - pathShare );
            break;

          }

          ${count(4)}
          let objectInfo = ( *transforms )[ hit.objectIndex ];
          var materialInfo = ( *materials )[ objectInfo.materialIndex ];
          materialInfo.color *= objectInfo.color.rgb;
          materialInfo.opacity *= objectInfo.color.a;

          view = - ray.direction;
          var vertexData = ${sampleTrianglePointFn}( hit.barycoord, hit.indices.xyz );
          vertexData.normal = normalize( transpose( objectInfo.inverseMatrixWorld ) * vertexData.normal );
          vertexData.tangent = vec4f( ( objectInfo.matrixWorld * vec4f( vertexData.tangent.xyz, 0.0 ) ).xyz, vertexData.tangent.w );
          vertexData.position = objectInfo.matrixWorld * vertexData.position;

          let blurRoughness = sqrt( clamp( 1.0 - filterGlossy * minPdf, 0.0, 1.0 ) ) * 0.5;
          surface = ${getSurfaceRecordFn}( materialInfo, vertexData, hit.side, hit.normal, view, blurRoughness );
          position = vertexData.position.xyz;
          geometryNormal = hit.normal;

          // partly transparent surfaces pass the ray on without a bounce
          if ( ${rand1}( ${RNG_INDEX_ALPHA_TEST}u ) > surface.opacity ) {
            if ( transparentBounce >= maxTransparentBounces ) {
              break;
            }
            ray.origin = ${offsetRayOriginFunc}( position, ray.direction, geometryNormal );
            ${rngNextBounce}();
            transparentBounce ++;
            bounce --;
            continue;
          }

          if ( hit.side < 0.0 && materialInfo.transmission > 0.0 ) {
            throughput *= ${transmissionAttenuationFunc}( hit.dist, materialInfo.attenuationColor, materialInfo.attenuationDistance );
          }

          let emission = ${clampPathContributionFunc}( throughput * surface.emission, bounce, 0.0, clampIndirect );
          diffuseLight += emission * pathShare;
          specularLight += emission * ( 1.0 - pathShare );

        }

        // rays from the G-buffer surface start a footprint further out
        let push = select( 0.0, push0, bounce == 0u );
        // the bench can leave out the first vertex's light samples (part 1), the bounce (part
        // 2) or the light samples where it lands (part 4)
        let sampleLights = ( parts & select( 4u, 1u, bounce == 0u ) ) != 0u;

        // The G-buffer surface takes two light samples: the sun, a direction in its cone,
        // then the sky or a point or spot light, chosen by their estimated share. Where the
        // bounce lands, shadow rays cost far more (they start everywhere), so it takes one:
        // the sun or one of the others, by their estimated irradiance. One loop body, so one
        // copy of the BSDF evaluation and of the shadow ray's traversal.
        sunChance = select( 0.0, 1.0, sunActive );
        lightChance = select( 0.0, 1.0, envActive || lightsCount > 0u );
        var firstSample = 0u;
        var lastSample = 1u;
        if ( bounce > 0u && sunChance > 0.0 && lightChance > 0.0 ) {
          let sunIrradiance = dot( sunRadiance, vec3f( 0.2126, 0.7152, 0.0722 ) ) / sunPdf;
          let othersIrradiance = envWeight + ${getLightsWeightFn}( position );
          sunChance = clamp( sunIrradiance / max( sunIrradiance + othersIrradiance, 1e-9 ), 0.1, 0.9 );
          lightChance = 1.0 - sunChance;
          let sunPicked = ${rand1}( ${RNG_INDEX_LIGHT_CHOICE}u ) < sunChance;
          firstSample = select( 1u, 0u, sunPicked );
          lastSample = firstSample;
        }
        for ( var lightSample = firstSample; lightSample <= lastSample; lightSample ++ ) {
          if ( ! sampleLights ) {
            break;
          }
          var direction: vec3f;
          var radiance: vec3f;
          var lightPdf: f32;
          var lightDistance: f32;
          var isMISWeighted = true;
          if ( lightSample == 0u ) {
            if ( ! sunActive ) {
              continue;
            }
            let r = ${rand2}( ${RNG_INDEX_SUN_SAMPLE}u );
            let cosTheta = 1.0 - r.x * ( 1.0 - sunCosMax );
            let sinTheta = sqrt( max( 0.0, 1.0 - cosTheta * cosTheta ) );
            let phi = 2.0 * 3.14159265 * r.y;
            direction = normalize( sunBasis * vec3f( cos( phi ) * sinTheta, sin( phi ) * sinTheta, cosTheta ) );
            radiance = sunRadiance;
            lightPdf = sunPdf * sunChance;
            lightDistance = ${LIGHT_FAR_DISTANCE};
          } else {
            if ( ! envActive && lightsCount == 0u ) {
              continue;
            }
            let ruv = ${rand3}( ${RNG_INDEX_DIRECT_LIGHT_SAMPLE}u );
            var selectionPdf = 0.0;
            let lightIndex = ${selectLightFn}( position, envWeight, ruv.x, &selectionPdf );
            if ( selectionPdf <= 0.0 ) {
              continue;
            }
            var lightRec: ${lightRecordStruct};
            if ( envActive && lightIndex == lightsCount ) {
              let envSample = ${sampleEnvDir}( ruv.yz );
              lightRec.direction = envSample.direction;
              lightRec.emission = envSample.color;
              lightRec.pdf = envSample.pdf;
              lightRec.dist = ${LIGHT_FAR_DISTANCE};
              lightRec.lightType = ${ENVIRONMENT_LIGHT_TYPE};
            } else {
              lightRec = ${randomLightSampleFn}( lightIndex, position, ruv.yz );
            }
            if ( lightRec.pdf <= 0.0 ) {
              continue;
            }
            direction = lightRec.direction;
            radiance = lightRec.emission;
            lightPdf = lightRec.pdf * selectionPdf * lightChance;
            lightDistance = lightRec.dist;
            isMISWeighted = ${isMISWeightLightFn}( lightRec.lightType );
          }
          let evalRec = ${bsdfEvalPdfFn}( view, direction, surface );
          if ( evalRec.pdf <= 0.0 || all( evalRec.color == vec3f( 0.0 ) ) ) {
            continue;
          }
          var shadowRay: ${rayStruct};
          let away = select( - geometryNormal, geometryNormal, dot( direction, geometryNormal ) >= 0.0 );
          shadowRay.origin = ${offsetRayOriginFunc}( position, direction, geometryNormal ) + away * push;
          shadowRay.direction = direction;
          // 0 is unbounded: a light within the push still stops its ray just short of it
          shadowRay.maxDist = select( max( lightDistance * ( 1.0 - ${LIGHT_EPSILON} ) - push, 1e-4 ), 0.0, lightDistance >= ${LIGHT_FAR_DISTANCE} );
          var shadowHit: ${raycastOutput};
          shadowHit.didHit = false;
          shadowHit.forwardBlocked = false;
          ${count(1)}
          if ( ${raycastShadowFn}( shadowRay, &shadowHit ) ) {
            continue;
          }
          // env + area lights are also found by BSDF rays, so MIS-weight them; punctual
          // lights take full weight, as does a light a BSDF ray could never reach
          let misWeight = select( 1.0, ${misHeuristicFn}( lightPdf, evalRec.pdf ), isMISWeighted && ! shadowHit.forwardBlocked );
          let contribution = ${clampPathContributionFunc}( throughput * radiance * evalRec.color * misWeight / lightPdf, bounce + 1u, 0.0, clampIndirect );
          var share = pathShare;
          if ( bounce == 0u ) {
            share = clamp( lambert * max( dot( shadingNormal, direction ), 0.0 ) / max( evalRec.color, vec3f( 1e-8 ) ), vec3f( 0.0 ), vec3f( 1.0 ) );
          }
          diffuseLight += contribution * share;
          specularLight += contribution * ( 1.0 - share );
        }

        // the last vertex has no ray to trace
        if ( bounce + 1u >= maxBounces || ( parts & 2u ) == 0u ) {
          break;
        }

        let scatterRec = ${bsdfSampleFn}( view, surface );
        if ( scatterRec.pdf <= 0.0 ) {
          break;
        }
        if ( bounce == 0u ) {
          pathShare = clamp( lambert * max( dot( shadingNormal, scatterRec.direction ), 0.0 ) / max( scatterRec.color, vec3f( 1e-8 ) ), vec3f( 0.0 ), vec3f( 1.0 ) );
        }
        minPdf = min( minPdf, scatterRec.pdf );

        // russian roulette, as the library's megakernel: past the viewport's 4 vertices, so
        // only the bench's long paths (48 in a closed sphere) take it
        if ( bounce >= 3u ) {
          let rrThroughput = throughput * scatterRec.color / scatterRec.pdf;
          let rrProb = saturate( sqrt( max( max( rrThroughput.r, rrThroughput.g ), rrThroughput.b ) ) );
          if ( rrProb <= 0.0 || ${rand1}( ${RNG_INDEX_RUSSIAN_ROULETTE}u ) > rrProb ) {
            break;
          }
          throughput /= rrProb;
        }

        throughput *= scatterRec.color / scatterRec.pdf;
        bsdfPdf = scatterRec.pdf;
        if ( all( throughput == vec3f( 0.0 ) ) ) {
          break;
        }

        let away = select( - geometryNormal, geometryNormal, dot( scatterRec.direction, geometryNormal ) >= 0.0 );
        ray.origin = ${offsetRayOriginFunc}( position, scatterRec.direction, geometryNormal ) + away * push;
        rayFrom = position;
        ray.direction = scatterRec.direction;
        ray.maxDist = 0.0;

        ${rngNextBounce}();

      }

      // an Inf or NaN would spread through the filter and stay in a still view's mean for
      // good; the sun in a mirror, divided by a small specular albedo, can pass half's 65504
      let diffuseOut = ${finiteLightFn}( diffuseLight / diffuseAlbedo );
      let specularOut = ${finiteLightFn}( specularLight / specularAlbedo );
      textureStore( ${params.outDiffuse}, pixel, vec4f( diffuseOut, hitDistance ) );
      textureStore( ${params.outSpecular}, pixel, vec4f( specularOut, hitDistance ) );

    }
  `;

  const kernel = new ComputeKernel(shader(params), {
    workgroupSize: [8, 8, 1],
    context: {
      random: RANDOM_BLUE_DITHER,
    },
  });
  const dispatch: number[] = [];

  return {
    outputs,
    /** With `countRays`: zero the counters before a frame, read them after it. */
    counters: counters
      ? {
          reset() {
            const attribute = counters.value as THREE.StorageBufferAttribute;
            (attribute.array as Uint32Array).fill(0);
            attribute.needsUpdate = true;
          },
          async read(renderer: THREE.WebGPURenderer) {
            const buffer = await renderer.getArrayBufferAsync(
              counters.value as THREE.StorageBufferAttribute,
            );
            const [pixels, shadow, , bounce, hits] = new Uint32Array(buffer);
            return { pixels: pixels!, shadow: shadow!, bounce: bounce!, hits: hits! };
          },
        }
      : null,
    /** The kernel binds a scene's buffers when it is built; a new scene compiles it again. */
    setScene(scene: LiveScene) {
      params.bvhData.value = scene.data();
      params.material.value = scene.material.getData();
      params.envInfo.value = scene.envInfo;
      params.lightsInfo.value = scene.lightsInfo;
      kernel.needsUpdate = true;
    },
    /** Kernel pixels for a G-buffer of this size: `stride` 1 is every pixel, 2 is one in four. */
    setSize(width: number, height: number, stride: number) {
      const w = Math.ceil(width / stride);
      const h = Math.ceil(height / stride);
      params.fullSize.value.set(width, height);
      params.stride.value = stride;
      params.size.value.set(w, h);
      const current = textureSize(outputs.diffuse);
      if (current.width === w && current.height === h) return;
      for (const key of ["diffuse", "specular"] as const) {
        const next = lightingTexture(outputs[key].name, w, h);
        outputs[key].dispose();
        outputs[key] = next;
      }
      params.outDiffuse.value = outputs.diffuse;
      params.outSpecular.value = outputs.specular;
    },
    /** Trace one frame. `phase` picks the G-buffer pixel within each stride × stride block. */
    run(
      renderer: THREE.WebGPURenderer,
      camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
      scene: LiveScene,
      settings: LiveKernelSettings,
      phase: [number, number],
    ) {
      params.phase.value.set(...phase);
      params.seed.value = settings.seed >>> 0;
      params.maxBounces.value = Math.max(0, settings.bounces);
      params.parts.value = settings.parts ?? 7;
      params.originPush.value = settings.originPush ?? 1.5;
      params.clampIndirect.value = settings.clampIndirect;
      params.invProj.value.copy(camera.projectionMatrixInverse);
      params.cameraWorld.value.copy(camera.matrixWorld);
      params.isOrtho.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
      // World size of one pixel at unit distance (perspective) or anywhere (orthographic).
      params.pixelAngle.value =
        2 / (camera.projectionMatrix.elements[5]! * params.fullSize.value.y);
      params.sunDir.value.copy(scene.sun.direction);
      params.sunCosMax.value = scene.sun.cosMax;
      const { r, g, b } = scene.sun.radiance;
      const sun = settings.sun === false ? 0 : 1;
      params.sunRadiance.value.set(r * sun, g * sun, b * sun);
      kernel.getDispatchSize(params.size.value.x, params.size.value.y, 1, dispatch);
      renderer.compute(kernel.kernel, dispatch);
    },
    dispose() {
      kernel.dispose();
      outputs.diffuse.dispose();
      outputs.specular.dispose();
    },
  };
}
