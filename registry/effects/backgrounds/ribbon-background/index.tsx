// Built using Hyperiux Vault: https://vault.hyperiux.com
"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";

const SHAPES = ["wave", "zigzag", "steps", "bounce", "double"] as const;

export type RibbonShape = (typeof SHAPES)[number];

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 aPosition;

void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform float uInfluence;
uniform vec3 uFirstColor;
uniform vec3 uSecondColor;
uniform vec3 uThirdColor;
uniform float uIntensity;
uniform float uThickness;
uniform float uMergeThickness;
uniform float uSpread;
uniform float uWaveHeight;
uniform float uPosition;
uniform float uPointerPull;
uniform float uPointerRadius;
uniform int uShape;

out vec4 fragColor;

const float REFERENCE_ASPECT = 2.2;
const float WAVE_NUMBER = 7.3;
const float WAVE_SPEED = 0.6;
const float WAVE_PHASE = 0.4;
const float SPLIT_ORIGIN = 0.2;
const float SPLIT_STRENGTH = 2.4;
const float CORE_STRENGTH = 4.0;
const float CORE_WIDTH = 2.6;
const float GLOW_STRENGTH = 1.6;
const float GLOW_SOFTNESS = 1.0;
const float GLOW_FALLOFF = 17.0;
const float MERGE_END = 0.6;
const float POINTER_REACH = 30.0;

vec2 waveShape(float angle) {
  float wave = sin(angle);
  float slope = cos(angle);

  if (uShape == 1) {
    float squeezed = wave * 0.97;
    float scale = 1.0 / asin(0.97);

    return vec2(asin(squeezed) * scale, 0.97 * slope * inversesqrt(1.0 - squeezed * squeezed) * scale);
  }

  if (uShape == 2) {
    float level = tanh(3.0 * wave);
    float scale = 1.0 / tanh(3.0);

    return vec2(level * scale, 3.0 * slope * (1.0 - level * level) * scale);
  }

  if (uShape == 3) {
    float halfWave = sin(angle * 0.5);
    float rounded = sqrt(halfWave * halfWave + 4e-3);
    float scale = 2.0 / (sqrt(1.004) - sqrt(4e-3));

    return vec2(1.0 - (rounded - sqrt(4e-3)) * scale, -scale * halfWave * cos(angle * 0.5) * 0.5 / rounded);
  }

  if (uShape == 4) {
    return vec2((wave + 0.5 * sin(2.0 * angle + 1.3)) / 1.4, (slope + cos(2.0 * angle + 1.3)) / 1.4);
  }

  return vec2(wave, slope);
}

float ribbon(float x, float y, float aspect, float unit, float side) {
  float stretch = max(aspect, 1.0) / REFERENCE_ASPECT;
  float splitStrength = SPLIT_STRENGTH * uSpread;
  float splitDistance = x - SPLIT_ORIGIN;
  float split = side * splitStrength * splitDistance * abs(splitDistance);
  float angle = WAVE_NUMBER * stretch * x + uTime * WAVE_SPEED + WAVE_PHASE + split;
  float angleSlope = WAVE_NUMBER * stretch + side * 2.0 * splitStrength * abs(splitDistance);
  float amplitude = uWaveHeight * unit;
  vec2 shape = waveShape(angle);
  float waveY = uPosition + amplitude * shape.x;
  float waveSlope = amplitude * shape.y * angleSlope;

  float pointerRadius = max(uPointerRadius, 1e-2);
  float pointerDistance = (x - uPointer.x) / pointerRadius;
  float falloff = exp(-pointerDistance * pointerDistance) * uInfluence * uPointerPull;
  float falloffSlope = -2.0 * falloff * pointerDistance / pointerRadius;
  float reach = POINTER_REACH * unit;
  float pointerGap = uPointer.y - waveY;
  float reachRatio = pointerGap / reach;
  float easing = inversesqrt(1.0 + reachRatio * reachRatio);
  float pull = pointerGap * easing;
  float pullSlope = -waveSlope * easing * easing * easing;

  float ribbonY = waveY + pull * falloff;
  float ribbonSlope = waveSlope + pullSlope * falloff + pull * falloffSlope;
  float slope = ribbonSlope / (aspect * 100.0);
  float gap = abs(y - ribbonY) / sqrt(1.0 + slope * slope);

  float splitBlend = smoothstep(0.0, MERGE_END, x);
  float width = max(mix(uMergeThickness, uThickness, splitBlend), 0.1) * unit;
  float coreDistance = gap / (CORE_WIDTH * width);
  float core = CORE_STRENGTH * exp(-coreDistance * coreDistance);
  float glow = GLOW_STRENGTH * unit / (gap + GLOW_SOFTNESS * width) * exp(-gap / (GLOW_FALLOFF * unit));

  return core + glow;
}

void main() {
  float aspect = uResolution.x / uResolution.y;
  float unit = min(aspect, 1.0);
  float x = gl_FragCoord.x / uResolution.x;
  float y = 100.0 - gl_FragCoord.y / uResolution.y * 100.0;

  vec3 energy = uFirstColor * ribbon(x, y, aspect, unit, 1.0)
    + uSecondColor * ribbon(x, y, aspect, unit, 0.0)
    + uThirdColor * ribbon(x, y, aspect, unit, -1.0);
  vec3 light = 1.0 - exp(-energy * uIntensity);

  fragColor = vec4(light, max(light.r, max(light.g, light.b)));
}`;

function subscribeToReducedMotion(callback: () => void) {
  const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  mediaQuery.addEventListener("change", callback);

  return () => mediaQuery.removeEventListener("change", callback);
}

function getReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getServerReducedMotion() {
  return false;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);

    gl.deleteShader(shader);
    throw new Error(String(log));
  }

  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string) {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);

    gl.deleteProgram(program);
    throw new Error(String(log));
  }

  return program;
}

function getUniformLocations(
  gl: WebGL2RenderingContext,
  program: WebGLProgram
): Record<string, WebGLUniformLocation | null> {
  const names = [
    "uResolution",
    "uTime",
    "uPointer",
    "uInfluence",
    "uFirstColor",
    "uSecondColor",
    "uThirdColor",
    "uIntensity",
    "uThickness",
    "uMergeThickness",
    "uSpread",
    "uWaveHeight",
    "uPosition",
    "uPointerPull",
    "uPointerRadius",
    "uShape",
  ];

  return Object.fromEntries(
    names.map((name) => [name, gl.getUniformLocation(program, name)])
  );
}

function hexToRgb(hex: string) {
  const digits = hex.replace("#", "");
  const fullHex =
    digits.length === 3
      ? digits
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : digits;
  const value = Number.parseInt(fullHex, 16) || 0;

  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
    (channel) => channel / 255
  );
}

function springStep(
  value: number,
  velocity: number,
  target: number,
  frequency: number,
  delta: number
) {
  const offset = value - target;
  const decay = Math.exp(-frequency * delta);
  const push = velocity + frequency * offset;

  return {
    value: target + (offset + push * delta) * decay,
    velocity: (velocity - frequency * push * delta) * decay,
  };
}

function getPointerPosition(event: PointerEvent, element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = ((event.clientY - rect.top) / rect.height) * 100;

  return { x, y, isInside: x >= 0 && x <= 1 && y >= 0 && y <= 100 };
}

function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    getServerReducedMotion
  );
}

interface RibbonSettings {
  firstColor: string;
  secondColor: string;
  thirdColor: string;
  intensity: number;
  thickness: number;
  mergeThickness: number;
  spread: number;
  waveHeight: number;
  position: number;
  shape: RibbonShape;
  speed: number;
  interactive: boolean;
  pointerPull: number;
  pointerRadius: number;
  pointerEase: number;
  reducedMotion: boolean;
}

interface RibbonShaderOptions {
  rootRef: RefObject<HTMLElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  settings: RibbonSettings;
}

function useRibbonShader({ rootRef, canvasRef, settings }: RibbonShaderOptions) {
  const settingsRef = useRef(settings);
  const redrawRef = useRef<() => void>(() => {});

  useEffect(() => {
    settingsRef.current = settings;
    redrawRef.current();
  });

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;

    if (!root || !canvas) return undefined;

    const gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
    });

    if (!gl) return undefined;

    let program: WebGLProgram;

    try {
      program = createProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    } catch (error) {
      console.error(error);
      return undefined;
    }

    const buffer = gl.createBuffer();

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);

    const uniforms = getUniformLocations(gl, program);

    const pointer = {
      x: 0.5,
      y: 50,
      velocityX: 0,
      velocityY: 0,
      targetX: 0.5,
      targetY: 50,
      influence: 0,
      influenceVelocity: 0,
      targetInfluence: 0,
    };

    let frameId = 0;
    let lastTime = 0;
    let elapsed = 0;
    let isPageVisible = !document.hidden;
    let isOnscreen = true;

    const draw = () => {
      const current = settingsRef.current;
      const influence = current.reducedMotion ? 0 : pointer.influence;

      gl.uniform1f(uniforms.uTime, elapsed);
      gl.uniform2f(uniforms.uPointer, pointer.x, pointer.y);
      gl.uniform1f(uniforms.uInfluence, influence);
      gl.uniform3fv(uniforms.uFirstColor, hexToRgb(current.firstColor));
      gl.uniform3fv(uniforms.uSecondColor, hexToRgb(current.secondColor));
      gl.uniform3fv(uniforms.uThirdColor, hexToRgb(current.thirdColor));
      gl.uniform1f(uniforms.uIntensity, current.intensity);
      gl.uniform1f(uniforms.uThickness, current.thickness);
      gl.uniform1f(uniforms.uMergeThickness, current.mergeThickness);
      gl.uniform1f(uniforms.uSpread, current.spread);
      gl.uniform1f(uniforms.uWaveHeight, current.waveHeight);
      gl.uniform1f(uniforms.uPosition, current.position);
      gl.uniform1f(uniforms.uPointerPull, current.pointerPull);
      gl.uniform1f(uniforms.uPointerRadius, current.pointerRadius);
      gl.uniform1i(uniforms.uShape, Math.max(0, SHAPES.indexOf(current.shape)));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const followPointer = (delta: number) => {
      const targetInfluence = settingsRef.current.interactive
        ? pointer.targetInfluence
        : 0;

      const frequency = settingsRef.current.pointerEase * 2;
      const nextX = springStep(pointer.x, pointer.velocityX, pointer.targetX, frequency, delta);
      const nextY = springStep(pointer.y, pointer.velocityY, pointer.targetY, frequency, delta);

      pointer.x = nextX.value;
      pointer.velocityX = nextX.velocity;
      pointer.y = nextY.value;
      pointer.velocityY = nextY.velocity;
      const nextInfluence = springStep(pointer.influence, pointer.influenceVelocity, targetInfluence, 6, delta);

      pointer.influence = Math.min(Math.max(nextInfluence.value, 0), 1);
      pointer.influenceVelocity = nextInfluence.velocity;
    };

    const resize = () => {
      const { width, height } = root.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.max(1, Math.round(width * pixelRatio));
      canvas.height = Math.max(1, Math.round(height * pixelRatio));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uResolution, canvas.width, canvas.height);
      draw();
    };

    const schedule = () => {
      if (frameId || !isPageVisible || !isOnscreen) return;
      if (settingsRef.current.reducedMotion) return;

      frameId = requestAnimationFrame(tick);
    };

    const tick = (now: number) => {
      frameId = 0;

      const delta = lastTime ? Math.min((now - lastTime) / 1000, 0.1) : 0;

      lastTime = now;
      elapsed += delta * settingsRef.current.speed;
      followPointer(delta);
      draw();
      schedule();
    };

    const resume = () => {
      lastTime = 0;
      schedule();
    };

    const handleVisibilityChange = () => {
      isPageVisible = !document.hidden;
      resume();
    };

    const handlePointerMove = (event: PointerEvent) => {
      const { x, y, isInside } = getPointerPosition(event, root);

      pointer.targetInfluence = isInside ? 1 : 0;

      if (!isInside) return;

      if (pointer.influence < 0.02) {
        pointer.x = x;
        pointer.y = y;
        pointer.velocityX = 0;
        pointer.velocityY = 0;
      }

      pointer.targetX = x;
      pointer.targetY = y;
    };

    const handlePointerLeave = () => {
      pointer.targetInfluence = 0;
    };

    const handleTouchEnd = (event: PointerEvent) => {
      if (event.pointerType === "touch") handlePointerLeave();
    };

    const intersectionObserver = new IntersectionObserver(([entry]) => {
      isOnscreen = entry.isIntersecting;
      resume();
    });

    const resizeObserver = new ResizeObserver(resize);

    redrawRef.current = () => {
      draw();
      resume();
    };

    intersectionObserver.observe(root);
    resizeObserver.observe(root);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerdown", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handleTouchEnd);
    window.addEventListener("pointercancel", handleTouchEnd);
    document.documentElement.addEventListener("pointerleave", handlePointerLeave);

    resize();
    schedule();

    return () => {
      redrawRef.current = () => {};
      cancelAnimationFrame(frameId);
      intersectionObserver.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerMove);
      window.removeEventListener("pointerup", handleTouchEnd);
      window.removeEventListener("pointercancel", handleTouchEnd);
      document.documentElement.removeEventListener("pointerleave", handlePointerLeave);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [rootRef, canvasRef]);
}

export interface RibbonBackgroundProps {
  children?: ReactNode;
  className?: string;
  firstColor?: string;
  secondColor?: string;
  thirdColor?: string;
  backgroundColor?: string;
  intensity?: number;
  thickness?: number;
  mergeThickness?: number;
  spread?: number;
  waveHeight?: number;
  position?: number;
  shape?: RibbonShape;
  speed?: number;
  interactive?: boolean;
  pointerPull?: number;
  pointerRadius?: number;
  pointerEase?: number;
}

export default function RibbonBackground({
  children,
  className = "",
  firstColor = "#ff0000",
  secondColor = "#00ff00",
  thirdColor = "#0000ff",
  backgroundColor = "#030303",
  intensity = 1,
  thickness = 1,
  mergeThickness = 1.8,
  spread = 1,
  waveHeight = 15,
  position = 70,
  speed = 1,
  interactive = true,
  pointerPull = 0.6,
  pointerRadius = 0.2,
  pointerEase = 6,
  shape = "wave",
}: RibbonBackgroundProps) {
  const reducedMotion = usePrefersReducedMotion();

  const rootRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useRibbonShader({
    rootRef,
    canvasRef,
    settings: {
      firstColor,
      secondColor,
      thirdColor,
      intensity,
      thickness,
      mergeThickness,
      spread,
      waveHeight,
      position,
      shape,
      speed,
      interactive,
      pointerPull,
      pointerRadius,
      pointerEase,
      reducedMotion,
    },
  });

  return (
    <section
      ref={rootRef}
      className={`relative h-screen w-full overflow-hidden ${className}`}
      style={{ backgroundColor }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 block h-full w-full"
      />

      {children && <div className="relative z-10 h-full w-full">{children}</div>}
    </section>
  );
}
