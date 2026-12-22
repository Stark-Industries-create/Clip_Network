import { API_BASE } from './saas-types';
import { workspaceHeader } from './active-workspace';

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
 * The style's colour on the playing picture: each video frame is drawn through the colour table the server made by
 * running the render's own per-pixel filters (`POST /clips/:id/editor/colour.png`, with the colour being tried).
 */
export interface Grader {
  /** Goes up when a new table is in use, so a paused frame is drawn again. */
  version: number;
  load(clipId: string, color: unknown, signal: AbortSignal): Promise<void>;
  clear(): void;
  /** The frame in the style's colours, or null when there are none to show (the plain frame is used). */
  draw(video: HTMLVideoElement): HTMLCanvasElement | null;
  destroy(): void;
}

/** Null when the browser has no WebGL: the preview then keeps the recording's own colours. */
export function createGrader(): Grader | null {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  let lut: WebGLTexture;
  let picture: WebGLTexture;
  try {
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE1);
    lut = texture(gl);
    gl.uniform1i(gl.getUniformLocation(program, 'lut'), 1);
    gl.activeTexture(gl.TEXTURE0);
    picture = texture(gl);
    gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
  } catch (error) {
    console.warn('Colour preview unavailable', error);
    return null;
  }
  let ready = false;
  let broken = false;
  let bySource = '';
  const grader: Grader = {
    version: 0,
    async load(clipId, color, signal) {
      try {
        const res = await fetch(`${API_BASE}/api/v1/clips/${clipId}/editor/colour.png`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...workspaceHeader() },
          body: JSON.stringify(color ? { color } : {}), signal,
        });
        // No per-pixel colour in this look (only a vignette, say).
        if (res.status === 404) { grader.clear(); return; }
        if (!res.ok) throw new Error(`Colour table ${res.status}`);
        const table = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        if (signal.aborted) return;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, lut);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, table);
        table.close();
        gl.activeTexture(gl.TEXTURE0);
        ready = true;
        bySource = '';
        grader.version += 1;
      } catch (error) {
        if (!signal.aborted) console.warn('Colour preview unavailable', error);
      }
    },
    clear() { if (ready) { ready = false; grader.version += 1; } },
    draw(video) {
      if (!ready || broken || gl.isContextLost()) return null;
      try {
        const key = `${video.src}|${video.currentTime}|${video.videoWidth}`;
        if (key === bySource && video.paused && !video.seeking) return canvas;
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.bindTexture(gl.TEXTURE_2D, picture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        bySource = key;
        return canvas;
      } catch (error) {
        // A video the browser will not share with WebGL (storage without CORS) keeps its plain colours.
        console.warn('Colour preview stopped', error);
        broken = true;
        return null;
      }
    },
    destroy() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
  return grader;
}
