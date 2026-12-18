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
uniform float uStripeWidth;
uniform float uSoftness;
uniform float uEdges;
uniform vec3 uBackground;
uniform vec3 uDeep;
uniform vec3 uLight;
uniform vec3 uPeak;
uniform float uSpread;
uniform float uAmbient;
uniform float uIntensity;
uniform float uGrain;
uniform float uChromatic;
uniform float uDispersion;
uniform float uHueRange;
uniform float uHueShift;
uniform float uHueDrift;
uniform float uDriftPhase;
uniform float uDriftOffset;

float Stripe(float n) {
  float h = hash12(vec2(n, 7.31));
  float h2 = hash12(vec2(n, 1.97));
  return pow(.5 + .5 * sin(iTime * (.3 + .7 * h2) + h * 6.283), 2.) * (.4 + .6 * h);
}

float Layer(float x, float width, float seed, float phase) {
  float q = x / width + phase + seed * 13.7;
  float i = floor(q - .5);
  float f = fract(q - .5);
  float s = max(uSoftness, .001) * .5;
  float v = mix(Stripe(i + seed * 101.), Stripe(i + 1. + seed * 101.), smoothstep(.5 - s, .5 + s, f));
  float boundary = (.5 - abs(fract(q) - .5)) * width;
  float line = exp(-boundary / (width * .04)) * uEdges * (.3 + v);
  return v + line;
}

float Light(float x) {
  return Layer(x, uStripeWidth, 0., uDriftPhase) * .6
       + Layer(x, uStripeWidth * 2.3, 1., uDriftPhase / 2.3) * .5
       + Layer(x, uStripeWidth * .55, 2., uDriftPhase / .55) * .25;
}

vec3 Ramp(float light, vec3 deep, vec3 lit, vec3 peak) {
  vec3 col = uBackground;
  col = mix(col, deep, smoothstep(0., .45, light));
  col = mix(col, lit, smoothstep(.35, 1., light));
  return mix(col, peak, smoothstep(1., 1.6, light));
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 p = (fragCoord - iResolution.xy * .5) / iResolution.y;
  float idle = -.25 + .3 * sin(iTime * .11);
  float mx = mix(idle, (iMouseSmooth.x - iResolution.x * .5) / iResolution.y, iMouseSmooth.z);

  float x = p.x;
  vec3 light = vec3(Light(x + uDispersion), Light(x), Light(x - uDispersion));

  float d = (p.x - mx) / uSpread;
  float envelope = mix(uAmbient, 1., exp(-d * d));
  envelope *= .75 + .35 * smoothstep(.6, -.6, p.y);
  light *= envelope * uIntensity;

  float hue = uHueShift + (x + uDriftOffset) * uHueRange + iTime * uHueDrift;
  vec3 spectrum = .5 + .5 * cos(6.28318 * (hue + vec3(0., .33, .67)));
  vec3 deep = mix(uDeep, spectrum * .35, uChromatic);
  vec3 lit = mix(uLight, spectrum, uChromatic);
  vec3 peak = mix(uPeak, mix(spectrum, vec3(1.), .6), uChromatic);

  vec3 col = vec3(
    Ramp(light.r, deep, lit, peak).r,
    Ramp(light.g, deep, lit, peak).g,
    Ramp(light.b, deep, lit, peak).b
  );

  col += grain(fragCoord) * uGrain;
  fragColor = vec4(col, 1.);
}
`;

export interface LightCurtainsProps {
  children?: ReactNode;
  className?: string;
  speed?: number;
  stripeWidth?: number;
  softness?: number;
  edges?: number;
  drift?: number;
  backgroundColor?: string;
  deepColor?: string;
  lightColor?: string;
  peakColor?: string;
  spread?: number;
  ambient?: number;
  intensity?: number;
  grain?: number;
  chromatic?: boolean;
  dispersion?: number;
  hueRange?: number;
  hueShift?: number;
  hueDrift?: number;
  pointerEase?: number;
}

export default function LightCurtains({
  children,
  className = "",
  speed = 1.2,
  stripeWidth = 0.055,
  softness = 0.91,
  edges = 0.69,
  drift = 0.01,
  backgroundColor = "#02021a",
  deepColor = "#0b2a8f",
  lightColor = "#2f74ff",
  peakColor = "#a9c6ff",
  spread = 0.33,
  ambient = 0,
  intensity = 1.22,
  grain = 0.13,
  chromatic = true,
  dispersion = 0.057,
  hueRange = 0.4,
  hueShift = 0,
  hueDrift = 0.02,
  pointerEase = 1.2,
}: LightCurtainsProps) {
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
      stillTime: 3,
      onTick: (state, delta, realDelta) => {
        state.width ??= stripeWidth;
        state.width += (stripeWidth - state.width) * (1 - Math.exp(-realDelta * 8));
        state.phase = (state.phase ?? 0) + (delta * drift) / state.width;
        state.offset = (state.offset ?? 0) + delta * drift;
      },
      uniforms: (state, still) => ({
        uStripeWidth: still ? stripeWidth : state.width ?? stripeWidth,
        uDriftPhase: still ? 0 : state.phase ?? 0,
        uDriftOffset: still ? 0 : state.offset ?? 0,
        uSoftness: softness,
        uEdges: edges,
        uBackground: hexToRgb(backgroundColor),
        uDeep: hexToRgb(deepColor),
        uLight: hexToRgb(lightColor),
        uPeak: hexToRgb(peakColor),
        uSpread: spread,
        uAmbient: ambient,
        uIntensity: intensity,
        uGrain: grain,
        uChromatic: chromatic ? 1 : 0,
        uDispersion: dispersion,
        uHueRange: hueRange,
        uHueShift: hueShift,
        uHueDrift: hueDrift,
      }),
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
