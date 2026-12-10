import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import {
  MeshBVH,
  MeshBVHUniformStruct,
  shaderStructs,
  shaderIntersectFunction,
  SAH,
} from "three-mesh-bvh";
import { BokehPass } from "three/examples/jsm/postprocessing/BokehPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

import { createFrameCadence } from "./frame-cadence.js";

const qualityTiers = [
  { fps: 30, perLayer: 8, bounces: 3, ratio: 1.25, pixels: 2_500_000 },
  { fps: 24, perLayer: 6, bounces: 2, ratio: 0.9, pixels: 1_500_000 },
  { fps: 24, perLayer: 5, bounces: 2, ratio: 0.7, pixels: 900_000 },
];
const initialized = new WeakSet();

export function initEmeraldBackground({
  containerSelector = ".emerald-bg",
  modelUrl = "/dflat.glb",
  copyrightYearSelector = "#copyright-year",
} = {}) {
  const copyrightYear = document.querySelector(copyrightYearSelector);
  if (copyrightYear) {
    copyrightYear.textContent = new Date().getFullYear().toString();
  }

  const container = document.querySelector(containerSelector);
  if (!container || initialized.has(container)) return;
  initialized.add(container);

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (reducedMotion.matches) return;
  startScene(container, modelUrl, reducedMotion);
}

function startScene(container, modelUrl, reducedMotion) {
  const mobile = window.matchMedia(
    "(max-width: 768px), (hover: none) and (pointer: coarse)",
  ).matches;
  let tier = mobile ? 2 : 0;
  const quality = () => qualityTiers[tier];
  const listeners = new AbortController();
  const { signal } = listeners;
  const crystals = [];
  let renderer, composer, bloomPass, bokehPass, outputPass, observer;
  let textureCube, geometry, bvh;
  let ready = false;
  let inViewport = true;
  let running = false;
  let cadence;
  let lastFrame;
  let animationFrame;

  const camera = new THREE.PerspectiveCamera(70, 1, 1, 3000);
  camera.position.z = 450;
  const scene = new THREE.Scene();
  scene.add(camera);

  function fallback() {
    if (signal.aborted) return;
    listeners.abort();
    observer?.disconnect();
    cancelAnimationFrame(animationFrame);
    renderer?.domElement.remove();
    for (const { mesh } of crystals) mesh.material.dispose();
    geometry?.dispose();
    bvh?.dispose();
    textureCube?.dispose();
    scene.background?.dispose();
    bokehPass?.dispose();
    bloomPass?.dispose();
    outputPass?.dispose();
    composer?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  }

  function resetTiming() {
    cadence = createFrameCadence(quality().fps);
    lastFrame = undefined;
  }

  function resize() {
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      quality().ratio,
      Math.sqrt(quality().pixels / (width * height)),
    );
    const pixelWidth = Math.max(1, Math.floor(width * ratio));
    const pixelHeight = Math.max(1, Math.floor(height * ratio));

    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(pixelWidth, pixelHeight, false);
    composer.setSize(pixelWidth, pixelHeight);
    for (const { mesh } of crystals) {
      mesh.material.uniforms.resolution.value.set(pixelWidth, pixelHeight);
    }
    resetTiming();
  }

  function updateLoop() {
    const shouldRun = ready && inViewport && document.visibilityState === "visible";
    if (running === shouldRun) return;
    running = shouldRun;
    resetTiming();
    if (running) {
      animationFrame = requestAnimationFrame(animate);
    } else {
      cancelAnimationFrame(animationFrame);
    }
  }

  function animate(time) {
    if (!running || signal.aborted) return;
    animationFrame = requestAnimationFrame(animate);
    if (!cadence.shouldRender(time)) return;

    const frameScale = Math.min(time - (lastFrame ?? time), 100) * 0.06;
    lastFrame = time;
    for (const { mesh, rotationSpeed } of crystals) {
      mesh.rotation.x += rotationSpeed.x * frameScale;
      mesh.rotation.y += rotationSpeed.y * frameScale;
      mesh.rotation.z += rotationSpeed.z * frameScale;
      if (mesh.visible) {
        mesh.updateMatrixWorld();
        mesh.material.uniforms.modelMatrixInverse.value.copy(mesh.matrixWorld).invert();
      }
    }

    try {
      composer.render();
      renderer.domElement.hidden = false;
      if (cadence.isTooSlow(performance.now())) {
        if (tier === qualityTiers.length - 1) {
          fallback();
          return;
        }

        tier++;
        if (bokehPass) {
          composer.removePass(bokehPass);
          bokehPass.dispose();
          bokehPass = undefined;
        }
        if (tier === 2 && bloomPass) {
          composer.removePass(bloomPass);
          bloomPass.dispose();
          bloomPass = undefined;
        }
        for (const { mesh, index } of crystals) {
          mesh.visible = index < quality().perLayer;
          mesh.material.uniforms.bounces.value = quality().bounces;
        }
        resize();
      }
    } catch {
      fallback();
    }
  }

  function loadModel(gltf) {
    const diamond = gltf.scene.getObjectByName("Diamond_1_0");
    if (signal.aborted) return;
    if (!diamond?.geometry) {
      fallback();
      return;
    }

    geometry = diamond.geometry;
    const bvhGeometry = geometry.index ? geometry.toNonIndexed() : geometry;
    bvh = new MeshBVHUniformStruct();
    bvh.updateFrom(new MeshBVH(bvhGeometry, { strategy: SAH }));

    const randomRotation = () => Math.random() * Math.PI * 2;
    const rotationSpeed = () => Math.random() * 0.005 - 0.0025;
    const colors = [new THREE.Color(1, 1, 1), new THREE.Color(1, 1, 3)];
    const depth = 400;
    const height = Math.tan(camera.fov * Math.PI / 360) * depth;
    const width = height * camera.aspect;

    for (let layer = 0; layer < 3; layer++) {
      for (let index = 0; index < quality().perLayer; index++) {
        const color = colors[Math.floor(Math.random() * colors.length)];
        const ior = 2.4;
        const material = new THREE.ShaderMaterial({
          uniforms: {
            envMap: { value: textureCube },
            bvh: { value: bvh },
            bounces: { value: quality().bounces },
            color: { value: color },
            ior: { value: ior },
            projectionMatrixInv: { value: camera.projectionMatrixInverse },
            viewMatrixInv: { value: camera.matrixWorld },
            modelMatrixInverse: { value: new THREE.Matrix4() },
            resolution: {
              value: new THREE.Vector2(),
            },
          },
          vertexShader: /*glsl*/ `
            varying vec3 vWorldPosition;
            varying vec3 vNormal;
            uniform mat4 viewMatrixInv;
            void main() {
                vWorldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
                vNormal = (viewMatrixInv * vec4(normalMatrix * normal, 0.0)).xyz;
                gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
            }
            `,
          fragmentShader: /*glsl*/ `
            precision highp isampler2D;
            precision highp usampler2D;
            varying vec3 vWorldPosition;
            varying vec3 vNormal;
            uniform samplerCube envMap;
            uniform float bounces;
            ${shaderStructs}
            ${shaderIntersectFunction}
            uniform BVH bvh;
            uniform float ior;
            uniform vec3 color;
            uniform mat4 modelMatrixInverse;
            uniform mat4 projectionMatrixInv;
            uniform mat4 viewMatrixInv;
            uniform mat4 modelMatrix;
            uniform vec2 resolution;
            vec3 totalInternalReflection(vec3 rd, vec3 normal, float ior) {
                vec3 rayDirection = rd;
                rayDirection = refract(rayDirection, normal, 1.0 / ior);
                vec3 rayOrigin = vWorldPosition + rayDirection * 0.001;
                rayOrigin = (modelMatrixInverse * vec4(rayOrigin, 1.0)).xyz;
                rayDirection = normalize((modelMatrixInverse * vec4(rayDirection, 0.0)).xyz);
                for(float i = 0.0; i < bounces; i++) {
                    uvec4 faceIndices = uvec4( 0u );
                    vec3 faceNormal = vec3( 0.0, 0.0, 1.0 );
                    vec3 barycoord = vec3( 0.0 );
                    float side = 1.0;
                    float dist = 0.0;
                    bvhIntersectFirstHit( bvh, rayOrigin, rayDirection, faceIndices, faceNormal, barycoord, side, dist );
                    vec3 hitPos = rayOrigin + rayDirection * max(dist - 0.001, 0.0);
                    faceNormal *= side;
                    vec3 tempDir = refract(rayDirection, faceNormal, ior);
                    if (length(tempDir) != 0.0) {
                        rayDirection = tempDir;
                        break;
                    }
                    rayDirection = reflect(rayDirection, faceNormal);
                    rayOrigin = hitPos + rayDirection * 0.01;
                }
                rayDirection = normalize((modelMatrix * vec4(rayDirection, 0.0)).xyz);
                return rayDirection;
            }
            void main() {
                vec2 uv = gl_FragCoord.xy / resolution;
                vec3 directionCamPerfect = (projectionMatrixInv * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
                directionCamPerfect = (viewMatrixInv * vec4(directionCamPerfect, 0.0)).xyz;
                directionCamPerfect = normalize(directionCamPerfect);
                vec3 rayDirection = normalize(vWorldPosition - cameraPosition);
                rayDirection = totalInternalReflection(rayDirection, vNormal, ior);
                vec3 finalColor = textureGrad(envMap, rayDirection, dFdx(directionCamPerfect), dFdy(directionCamPerfect)).rgb * color;
                gl_FragColor = vec4(finalColor, 1.0);
            }
            `,
        });


        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(
          (Math.random() - 0.5) * width * 1.5,
          (Math.random() - 0.5) * height * 1.5,
          (layer - 1) * depth / 2,
        );
        mesh.rotation.set(randomRotation(), randomRotation(), randomRotation());
        mesh.scale.multiplyScalar(10 + Math.random() * 20);
        crystals.push({
          index,
          mesh,
          rotationSpeed: { x: rotationSpeed(), y: rotationSpeed(), z: rotationSpeed() },
        });
        scene.add(mesh);
        if (bokehPass && layer === 2 && index === 0) {
          bokehPass.uniforms.focus.value = mesh.position.distanceTo(camera.position);
        }
      }
    }
    resize();
    ready = true;
    updateLoop();
  }

  try {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "low-power" });
    if (
      !renderer.extensions.has("EXT_color_buffer_float") &&
      !renderer.extensions.has("EXT_color_buffer_half_float")
    ) {
      fallback();
      return;
    }
    renderer.debug.onShaderError = () => {
      throw new Error("Emerald background shader compilation failed");
    };
    renderer.autoClear = false;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const canvas = renderer.domElement;
    canvas.hidden = true;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.addEventListener("webglcontextlost", fallback, { signal });
    container.appendChild(canvas);

    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    if (tier === 0) {
      bokehPass = new BokehPass(scene, camera, { focus: 30, aperture: 0.00001, maxblur: 0.01 });
      composer.addPass(bokehPass);
    }
    if (tier < 2) {
      bloomPass = new UnrealBloomPass(new THREE.Vector2(), 0.8, 0.8, 0.65);
      composer.addPass(bloomPass);
    }
    outputPass = new OutputPass();
    composer.addPass(outputPass);

    resize();
    createSceneTextures();
    window.addEventListener("resize", resize, { signal });
    document.addEventListener("visibilitychange", updateLoop, { signal });
    reducedMotion.addEventListener("change", (event) => {
      if (event.matches) fallback();
    }, { signal });
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(([entry]) => {
        if (signal.aborted) return;
        inViewport = entry.isIntersecting;
        updateLoop();
      });
      observer.observe(container);
    }
    new GLTFLoader().load(modelUrl, (gltf) => {
      try {
        loadModel(gltf);
      } catch {
        fallback();
      }
    }, undefined, fallback);
  } catch {
    fallback();
  }

  function createSceneTextures() {
    function showBgGradient(colorSides, colorMiddle, w, h, intensity) {
      // Create a canvas element
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");

      // Parse hex color to RGB
      function hexToRgb(hex) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return { r, g, b };
      }

      // Convert RGB to hex
      function rgbToHex(r, g, b) {
        return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
      }

      // Convert RGB to HSV
      function rgbToHsv(r, g, b) {
        (r /= 255), (g /= 255), (b /= 255);
        const max = Math.max(r, g, b),
          min = Math.min(r, g, b);
        let h,
          s,
          v = max;
        const d = max - min;
        s = max === 0 ? 0 : d / max;

        if (max === min) {
          h = 0; // achromatic
        } else {
          switch (max) {
            case r:
              h = (g - b) / d + (g < b ? 6 : 0);
              break;
            case g:
              h = (b - r) / d + 2;
              break;
            case b:
              h = (r - g) / d + 4;
              break;
          }
          h /= 6;
        }
        return { h, s, v };
      }

      // Convert HSV to RGB
      function hsvToRgb(h, s, v) {
        let r, g, b;
        const i = Math.floor(h * 6);
        const f = h * 6 - i;
        const p = v * (1 - s);
        const q = v * (1 - f * s);
        const t = v * (1 - (1 - f) * s);

        switch (i % 6) {
          case 0:
            (r = v), (g = t), (b = p);
            break;
          case 1:
            (r = q), (g = v), (b = p);
            break;
          case 2:
            (r = p), (g = v), (b = t);
            break;
          case 3:
            (r = p), (g = q), (b = v);
            break;
          case 4:
            (r = t), (g = p), (b = v);
            break;
          case 5:
            (r = v), (g = p), (b = q);
            break;
        }

        return {
          r: Math.round(r * 255),
          g: Math.round(g * 255),
          b: Math.round(b * 255),
        };
      }

      // Lighten color in HSV space (increases Value while preserving Hue and Saturation)
      function lightenHsv(rgb, factor) {
        const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        // Increase value (brightness) while keeping hue and saturation
        hsv.v = Math.min(1, hsv.v + (1 - hsv.v) * factor);
        return hsvToRgb(hsv.h, hsv.s, hsv.v);
      }

      // Convert middle color to RGB
      const middleRgb = hexToRgb(colorMiddle);

      for (let y = 0; y < h; y++) {
        // Calculate lightness factor (0 at top, 1 at bottom)
        const lightnessFactor = (y / h) * intensity;

        // Lighten the middle color in HSV space
        const lightenedRgb = lightenHsv(middleRgb, lightnessFactor);
        const currentMiddleColor = rgbToHex(
          lightenedRgb.r,
          lightenedRgb.g,
          lightenedRgb.b,
        );

        // Create gradient for this scanline
        const gradient = ctx.createLinearGradient(0, y, w, y);
        gradient.addColorStop(0, colorSides);
        gradient.addColorStop(0.5, currentMiddleColor);
        gradient.addColorStop(1, colorSides);

        // Draw this scanline
        ctx.fillStyle = gradient;
        ctx.fillRect(0, y, w, 1);
      }

      return canvas;
    }

    const colors = [];
    for (let i = 0; i < 6; i++) {
      const color = showBgGradient("#122804", "#404040", 512, 512, 1 / (i + 1));
      colors.push(color);
    }
    const bgColor = showBgGradient("#080215", "#09011b", 512, 512, 0.025);
    textureCube = new THREE.CubeTexture(colors);
    textureCube.needsUpdate = true;
    scene.background = new THREE.CanvasTexture(bgColor);
    scene.background.needsUpdate = true;
  }
}
