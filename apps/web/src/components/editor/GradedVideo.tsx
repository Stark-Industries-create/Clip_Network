'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { API_BASE } from '@/lib/saas-types';
import { workspaceHeader } from '@/lib/active-workspace';

/** Levels per channel in the server's colour table (4096 x 64: blue slices of red across, green down). */
const LUT_SIZE = 64;

const VERTEX = `attribute vec2 p; varying vec2 uv;
void main() { uv = vec2((p.x + 1.0) / 2.0, (1.0 - p.y) / 2.0); gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAGMENT = `precision mediump float;
uniform sampler2D frame; uniform sampler2D lut; varying vec2 uv;
const float N = ${LUT_SIZE.toFixed(1)};
vec3 lookup(vec3 c) {
  float b = c.b * (N - 1.0);
  float b0 = floor(b);
  float b1 = min(b0 + 1.0, N - 1.0);
  float x = c.r * (N - 1.0) + 0.5;
  float y = (c.g * (N - 1.0) + 0.5) / N;
  vec3 low = texture2D(lut, vec2((b0 * N + x) / (N * N), y)).rgb;
  vec3 high = texture2D(lut, vec2((b1 * N + x) / (N * N), y)).rgb;
  return mix(low, high, b - b0);
}
void main() { gl_FragColor = vec4(lookup(texture2D(frame, uv).rgb), 1.0); }`;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
  return shader;
}

function texture(gl: WebGLRenderingContext) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

/**
 * The style's colour on the playing proxy: each video frame is drawn through the colour table the server made
 * by running the render's own per-pixel filters (`POST /clips/:id/editor/colour.png`, with the colour being tried).
 * The canvas sits exactly over the picture inside the <video> box. Without WebGL or the table it draws nothing and
 * the plain video shows.
 */
export function GradedVideo({ video, clipId, token, color, onUnavailable }: {
  video: RefObject<HTMLVideoElement | null>; clipId: string; token: string | null;
  /** The colour being tried (the style's `color`); null for the clip's own. */
  color: unknown;
  onUnavailable: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const colorJson = color ? JSON.stringify(color) : null;

  useEffect(() => {
    const element = canvas.current;
    if (!element || !token) return;
    let cancelled = false;
    let frameId = 0;
    void (async () => {
      try {
        const gl = element.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: false });
        if (!gl) throw new Error('WebGL unavailable');
        const res = await fetch(`${API_BASE}/api/v1/clips/${clipId}/editor/colour.png`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...workspaceHeader() },
          body: JSON.stringify(colorJson ? { color: JSON.parse(colorJson) as unknown } : {}),
        });
        // No per-pixel colour in this look (only a vignette, say): nothing to draw, which is not a failure.
        if (res.status === 404) return;
        if (!res.ok) throw new Error(`Colour table ${res.status}`);
        const table = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        if (cancelled) return;
        const program = gl.createProgram()!;
        gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
        gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
        gl.linkProgram(program);
        gl.useProgram(program);
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const at = gl.getAttribLocation(program, 'p');
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
        gl.activeTexture(gl.TEXTURE1);
        texture(gl);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, table);
        gl.uniform1i(gl.getUniformLocation(program, 'lut'), 1);
        gl.activeTexture(gl.TEXTURE0);
        texture(gl);
        gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
        const draw = () => {
          const source = video.current;
          if (cancelled) return;
          // Mid-seek the decoder may hand over an empty frame; the last drawn one stays on screen instead.
          if (source && source.readyState >= 2 && !source.seeking && source.videoWidth) try {
            // The picture inside the <video> box (object-contain letterboxes the wide shot).
            const boxW = source.clientWidth;
            const boxH = source.clientHeight;
            const scale = Math.min(boxW / source.videoWidth, boxH / source.videoHeight);
            const w = source.videoWidth * scale;
            const h = source.videoHeight * scale;
            element.style.left = `${source.offsetLeft + (boxW - w) / 2}px`;
            element.style.top = `${source.offsetTop + (boxH - h) / 2}px`;
            element.style.width = `${w}px`;
            element.style.height = `${h}px`;
            const ratio = window.devicePixelRatio || 1;
            const pw = Math.max(1, Math.round(w * ratio));
            const ph = Math.max(1, Math.round(h * ratio));
            if (element.width !== pw || element.height !== ph) { element.width = pw; element.height = ph; }
            gl.viewport(0, 0, pw, ph);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            element.hidden = false;
          } catch (error) {
            // A video the browser will not share with WebGL (storage without CORS) keeps its plain colours.
            console.warn('Colour preview stopped', error);
            element.hidden = true;
            onUnavailable();
            return;
          }
          frameId = requestAnimationFrame(draw);
        };
        draw();
      } catch (error) {
        console.warn('Colour preview unavailable', error);
        if (!cancelled) onUnavailable();
      }
    })();
    return () => { cancelled = true; cancelAnimationFrame(frameId); };
  }, [clipId, token, video, onUnavailable, colorJson]);

  return <canvas ref={canvas} hidden className="pointer-events-none absolute" aria-hidden />;
}

/**
 * FFmpeg's natural vignette (`vignette=angle=a`): each pixel is multiplied by cos(a * d)^4, where d is its
 * distance from the frame's centre over the distance to a corner. Drawn as a darkening layer over the frame.
 */
export function Vignette({ angle }: { angle: number }) {
  const stops = Array.from({ length: 11 }, (_, i) => {
    const d = i / 10;
    const factor = Math.cos(angle * d) ** 4;
    return `rgba(0,0,0,${(1 - factor).toFixed(4)}) ${(d * 100).toFixed(0)}%`;
  });
  return <div aria-hidden className="pointer-events-none absolute inset-0" style={{ backgroundImage: `radial-gradient(circle farthest-corner at 50% 50%, ${stops.join(', ')})` }} />;
}
