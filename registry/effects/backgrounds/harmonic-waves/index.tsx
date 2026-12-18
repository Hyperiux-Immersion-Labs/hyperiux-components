// Built using Hyperiux Vault: https://vault.hyperiux.com
"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";

type ShaderUniformValue = number | number[];

type ShaderUniforms = Record<string, ShaderUniformValue>;

type ShaderTickState = Record<string, number | undefined>;

interface ShaderBackgroundSettings {
  speed: number;
  pointerEase: number;
  reducedMotion: boolean;
  stillTime?: number;
  onTick?: (state: ShaderTickState, delta: number, realDelta: number) => void;
  uniforms:
    | ShaderUniforms
    | ((state: ShaderTickState, still: boolean) => ShaderUniforms);
}

interface UseShaderBackgroundOptions {
  rootRef: RefObject<HTMLElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  fragment: string;
  settings: ShaderBackgroundSettings;
}

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 aPosition;

void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAGMENT_HEADER = `#version 300 es
precision highp float;

uniform vec3 iResolution;
uniform float iTime;
uniform vec3 iMouseSmooth;

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float grain(vec2 fragCoord) {
  return hash12(fragCoord + fract(iTime * 7.13) * 917.) - .5;
}
`;

const FRAGMENT_FOOTER = `
void main() {
  vec4 color = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(color, gl_FragCoord.xy);
  outColor = vec4(color.rgb, 1.0);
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

function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    getServerReducedMotion
  );
}

function hexToRgb(hex: string): number[] {
  const digits = hex.replace("#", "");
  const fullHex =
    digits.length === 3
      ? digits
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : digits.slice(0, 6);
  const value = Number.parseInt(fullHex, 16) || 0;

  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
    (channel) => channel / 255
  );
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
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

function createProgram(
  gl: WebGL2RenderingContext,
  fragment: string
): WebGLProgram {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragmentShader = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    FRAGMENT_HEADER + fragment + FRAGMENT_FOOTER
  );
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

function setUniform(
  gl: WebGL2RenderingContext,
  location: WebGLUniformLocation | null,
  value: ShaderUniformValue
) {
  if (!location) return;
  if (typeof value === "number") gl.uniform1f(location, value);
  else if (value.length === 2) gl.uniform2fv(location, value);
  else if (value.length === 3) gl.uniform3fv(location, value);
  else if (value.length === 4) gl.uniform4fv(location, value);
}

function useShaderBackground({
  rootRef,
  canvasRef,
  fragment,
  settings,
}: UseShaderBackgroundOptions) {
  const settingsRef = useRef(settings);
  const redrawRef = useRef(() => {});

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
    });

    if (!gl) return undefined;

    let program: WebGLProgram;

    try {
      program = createProgram(gl, fragment);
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

    const locations = new Map<string, WebGLUniformLocation | null>();
    const getLocation = (name: string) => {
      if (!locations.has(name)) {
        locations.set(name, gl.getUniformLocation(program, name));
      }

      return locations.get(name) as WebGLUniformLocation | null;
    };

    const pointer = { x: 0, y: 0, hovering: false };
    const smooth = { x: 0, y: 0, hover: 0 };

    let frameId = 0;
    let lastTime = 0;
    let elapsed = 0;
    let sized = false;
    let isPageVisible = !document.hidden;
    let isOnscreen = true;
    const tickState: ShaderTickState = {};

    const draw = () => {
      const current = settingsRef.current;
      const still = current.reducedMotion;
      const time = still ? current.stillTime ?? 0 : elapsed;
      const mouseX = still ? canvas.width / 2 : smooth.x;
      const mouseY = still ? canvas.height / 2 : smooth.y;
      const hover = still ? 0 : smooth.hover;

      gl.uniform3f(getLocation("iResolution"), canvas.width, canvas.height, 1);
      gl.uniform1f(getLocation("iTime"), time);
      gl.uniform3f(getLocation("iMouseSmooth"), mouseX, mouseY, hover);

      const uniforms =
        typeof current.uniforms === "function"
          ? current.uniforms(tickState, still)
          : current.uniforms;

      for (const [name, value] of Object.entries(uniforms)) {
        setUniform(gl, getLocation(name), value);
      }

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const followPointer = (delta: number) => {
      const ease = 1 - Math.exp(-delta * settingsRef.current.pointerEase);
      const targetX = pointer.hovering ? pointer.x : canvas.width / 2;
      const targetY = pointer.hovering ? pointer.y : canvas.height / 2;

      smooth.x += (targetX - smooth.x) * ease;
      smooth.y += (targetY - smooth.y) * ease;
      smooth.hover += ((pointer.hovering ? 1 : 0) - smooth.hover) * ease;
    };

    const resize = () => {
      const { width, height } = root.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.max(1, Math.round(width * pixelRatio));
      canvas.height = Math.max(1, Math.round(height * pixelRatio));
      gl.viewport(0, 0, canvas.width, canvas.height);

      if (!sized) {
        smooth.x = canvas.width / 2;
        smooth.y = canvas.height / 2;
        sized = true;
      }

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
      settingsRef.current.onTick?.(tickState, delta * settingsRef.current.speed, delta);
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
      const rect = root.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;

      pointer.hovering = inside;

      if (!inside) return;

      const scale = canvas.width / rect.width;

      pointer.x = (event.clientX - rect.left) * scale;
      pointer.y = (rect.bottom - event.clientY) * scale;
    };

    const handlePointerLeave = () => {
      pointer.hovering = false;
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
  }, [rootRef, canvasRef, fragment]);
}

const FRAGMENT_SHADER = `
uniform float uDensity;
uniform float uWaveStrength;
uniform float uRefraction;
uniform float uChroma;
uniform float uHighlight;
uniform float uShading;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uBackground;
uniform float uGlowSize;
uniform float uIntensity;
uniform float uCursorBend;
uniform float uBendRadius;
uniform float uWaveMotion;

vec3 Backdrop(vec2 p, vec2 mouse) {
  float r2 = uGlowSize * uGlowSize;
  vec2 dA = p - mouse;
  vec2 drift = vec2(.45 * sin(iTime * .21), .22 * cos(iTime * .17));
  vec2 dB = p - drift;
  vec3 col = uBackground;
  col += uColorA * exp(-dot(dA, dA) / r2) * uIntensity;
  col += uColorB * exp(-dot(dB, dB) / (r2 * 1.4)) * uIntensity * .8;
  return col;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.x;
  uv.y *= 1.25;
  float time = iTime * 0.000628;

  vec3 params1 = vec3(20.0, 100.0 + 12.5 * uv.y, 0.0);
  vec3 params2 = vec3(0.03125 - 0.03125 * uv.y, 0.125 - 0.0625 * -time + 0.0625 * uv.y, 0.0);
  vec3 params3 = vec3(0.025 - 0.025 * uv.y * 4., 0.125 - 0.0125 * -time + 0.25 * uv.y, 0.01);
  vec3 params4 = vec3(0.25 - 0.025 * uv.y * 2., 1.125 - 0.125 * -time + 1.0 * uv.y, 1.0);

  float scroll = params1.x * sin(uv.x / params1.y + time) + params1.z;
  float bend = params2.x * cos(uv.x / params2.y);
  bend += params3.x * sin(uv.x / params3.y + time) + params3.z;
  bend += params4.x * sin(uv.x / params4.y + time) + params4.z;
  float y = uv.y + scroll + bend * uWaveStrength;

  float sway = sin(uv.x * 3.1 + iTime * .35) * .6
             + sin(uv.x * 5.7 - iTime * .23 + uv.y * 2.) * .4;
  y += sway * uWaveMotion * .03;

  vec2 p = (fragCoord - iResolution.xy * .5) / iResolution.y;
  vec2 mouse = (iMouseSmooth.xy - iResolution.xy * .5) / iResolution.y;

  vec2 dm = p - mouse;
  float r = max(uBendRadius, .01);
  float bulge = exp(-dot(dm, dm) / (r * r));
  y += bulge * uCursorBend * iMouseSmooth.z * iResolution.y / iResolution.x;

  float v = y * uDensity;
  float f = fract(v);

  float o = (f - .5) * uRefraction;
  vec3 col;
  col.r = Backdrop(p + vec2(0., o * (1. - uChroma)), mouse).r;
  col.g = Backdrop(p + vec2(0., o), mouse).g;
  col.b = Backdrop(p + vec2(0., o * (1. + uChroma)), mouse).b;

  col *= mix(1. - uShading, 1., smoothstep(0., 1., f));
  float aa = fwidth(v) * 1.5;
  float edge = exp(-f / max(aa * 2., .02)) + .35 * exp(-(1. - f) / max(aa * 3., .03));
  col += edge * uHighlight * mix(vec3(1.), col * 3., .5) * .5;

  fragColor = vec4(col, 1.0);
}
`;

export interface HarmonicWavesProps {
  children?: ReactNode;
  className?: string;
  speed?: number;
  density?: number;
  waveStrength?: number;
  refraction?: number;
  chroma?: number;
  highlight?: number;
  shading?: number;
  pointerColor?: string;
  driftColor?: string;
  backgroundColor?: string;
  glowSize?: number;
  intensity?: number;
  cursorBend?: number;
  bendRadius?: number;
  waveMotion?: number;
  pointerEase?: number;
}

export default function HarmonicWaves({
  children,
  className = "",
  speed = 0.85,
  density = 19.5,
  waveStrength = 1.2,
  refraction = 0.335,
  chroma = 0,
  highlight = 0.21,
  shading = 0.1,
  pointerColor = "#7770ff",
  driftColor = "#000000",
  backgroundColor = "#05060f",
  glowSize = 0.24,
  intensity = 1.97,
  cursorBend = 0.14,
  bendRadius = 0.8,
  waveMotion = 3,
  pointerEase = 4.5,
}: HarmonicWavesProps) {
  const reducedMotion = usePrefersReducedMotion();

  const rootRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useShaderBackground({
    rootRef,
    canvasRef,
    fragment: FRAGMENT_SHADER,
    settings: {
      speed,
      pointerEase,
      reducedMotion,
      stillTime: 0,
      uniforms: {
        uDensity: density,
        uWaveStrength: waveStrength,
        uRefraction: refraction,
        uChroma: chroma,
        uHighlight: highlight,
        uShading: shading,
        uColorA: hexToRgb(pointerColor),
        uColorB: hexToRgb(driftColor),
        uBackground: hexToRgb(backgroundColor),
        uGlowSize: glowSize,
        uIntensity: intensity,
        uCursorBend: cursorBend,
        uBendRadius: bendRadius,
        uWaveMotion: waveMotion,
      },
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
