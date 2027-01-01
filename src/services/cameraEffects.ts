/**
 * Camera effects in video calls (Privacy > Allow camera effects). Everything runs on this phone: the picture is
 * changed here before it is sent; nothing extra is uploaded.
 *
 * One EffectPipeline per call, made the first time an effect is chosen and kept until the call ends:
 * - The camera picture is drawn at most 480p onto one WebGL canvas (the phone's GPU) and that canvas's video
 *   track is what is sent. Choosing another effect only changes a shader setting: no new camera, canvas or
 *   track, so switching is instant and uses no extra memory.
 * - Filters (Warm, Cool, Black & white, Vivid), Touch-up and Low light: one fragment shader.
 * - Background blur: the person is found on a tiny copy of the picture (256x144) every third frame (MediaPipe
 *   selfie segmentation, CPU, loaded once with a time limit); the shader blurs everything behind them. If the
 *   model can't load or fails, the pipeline falls back to the normal picture and says so (onProblem).
 * Only effects this device can really do are offered (supportedEffects).
 */
export type CameraEffect = 'none' | 'blur' | 'touchup' | 'lowlight' | 'warm' | 'cool' | 'mono' | 'vivid';

export const EFFECTS: { id: CameraEffect; label: string; group: 'effects' | 'filters' }[] = [
  { id: 'none', label: 'None', group: 'effects' },
  { id: 'blur', label: 'Background blur', group: 'effects' },
  { id: 'touchup', label: 'Touch-up', group: 'effects' },
  { id: 'lowlight', label: 'Low light', group: 'effects' },
  { id: 'warm', label: 'Warm', group: 'filters' },
  { id: 'cool', label: 'Cool', group: 'filters' },
  { id: 'mono', label: 'Black & white', group: 'filters' },
  { id: 'vivid', label: 'Vivid', group: 'filters' },
];

const MODE: Record<CameraEffect, number> = { none: 0, blur: 1, touchup: 2, lowlight: 3, warm: 4, cool: 5, mono: 6, vivid: 7 };
const MAX_SIDE = 480;        // the shorter side of the processed picture
const FPS = 20;
const SMALL_W = 256;         // segmentation / blur source
const SMALL_H = 144;
const SEGMENT_EVERY = 3;     // frames
const SEGMENTER_TIMEOUT_MS = 15_000;
const MEDIAPIPE_VERSION = '0.10.14';
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';

const log = (message: string, detail?: unknown) => console.info(`[Effects] ${message}`, detail ?? '');
const warn = (message: string, detail?: unknown) => console.warn(`[Effects] ${message}`, detail ?? '');

const EFFECT_KEY = 'echat_camera_effect';
/** The last effect I picked (this phone). */
export const lastEffect = (): CameraEffect => { try { const value = localStorage.getItem(EFFECT_KEY) as CameraEffect | null; return value && EFFECTS.some(item => item.id === value) ? value : 'none'; } catch { return 'none'; } };
export const rememberEffect = (effect: CameraEffect) => { try { localStorage.setItem(EFFECT_KEY, effect); } catch { /* ignore */ } };

/** Privacy > Allow camera effects (saved on the account; on unless turned off). */
export const cameraEffectsAllowed = (privacySettings: unknown) => (privacySettings as { cameraEffects?: boolean } | undefined)?.cameraEffects !== false;

function webglWorks(): boolean {
  try {
    const canvas = document.createElement('canvas');
    if (typeof canvas.captureStream !== 'function') return false;
    const gl = canvas.getContext('webgl');
    const ok = Boolean(gl);
    (gl?.getExtension('WEBGL_lose_context'))?.loseContext();
    return ok;
  } catch { return false; }
}

let supportCache: CameraEffect[] | null = null;
/** The effects this device can do (always includes None). */
export async function supportedEffects(): Promise<CameraEffect[]> {
  if (supportCache) return supportCache;
  const list: CameraEffect[] = ['none'];
  if (webglWorks()) {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    // Background blur needs a little more: WebAssembly and not a very low-memory phone.
    if (typeof WebAssembly === 'object' && !(typeof memory === 'number' && memory < 2)) list.push('blur');
    list.push('touchup', 'lowlight', 'warm', 'cool', 'mono', 'vivid');
  }
  supportCache = list;
  return list;
}

/* ------------------------------------------------------------------ segmentation (background blur) */

interface Segmenter { segmentForVideo: (image: HTMLCanvasElement, time: number) => { confidenceMasks?: { getAsFloat32Array: () => Float32Array; width: number; height: number }[]; close: () => void }; close: () => void }
let segmenterPromise: Promise<Segmenter> | null = null;
let segmenterFailedAt = 0;

/** Load the selfie segmenter once (CPU, small input), with a time limit. A failure is kept for a minute. */
function loadSegmenter(): Promise<Segmenter> {
  if (segmenterPromise) return segmenterPromise;
  if (Date.now() - segmenterFailedAt < 60_000) return Promise.reject(new Error('Background blur failed a moment ago.'));
  const started = Date.now();
  segmenterPromise = Promise.race([
    (async () => {
      const vision = await import('@mediapipe/tasks-vision');
      const files = await vision.FilesetResolver.forVisionTasks(WASM_URL);
      const segmenter = await vision.ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
      });
      log('background model ready', { ms: Date.now() - started });
      return segmenter as unknown as Segmenter;
    })(),
    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('The background model took too long to load.')), SEGMENTER_TIMEOUT_MS)),
  ]).catch(error => { segmenterPromise = null; segmenterFailedAt = Date.now(); throw error; });
  return segmenterPromise;
}

/* ------------------------------------------------------------------ WebGL */

const VERTEX = `attribute vec2 a_pos; varying vec2 v_uv;
void main() { v_uv = vec2((a_pos.x + 1.0) * 0.5, 1.0 - (a_pos.y + 1.0) * 0.5); gl_Position = vec4(a_pos, 0.0, 1.0); }`;
const FRAGMENT = `precision mediump float;
uniform sampler2D u_frame; uniform sampler2D u_small; uniform sampler2D u_mask;
uniform int u_mode; uniform vec2 u_texel; uniform vec2 u_smallTexel; uniform float u_maskReady;
varying vec2 v_uv;
vec3 sat(vec3 c, float s) { float l = dot(c, vec3(0.299, 0.587, 0.114)); return mix(vec3(l), c, s); }
void main() {
  vec3 c = texture2D(u_frame, v_uv).rgb;
  if (u_mode == 1) {
    vec3 b = vec3(0.0);
    for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) b += texture2D(u_small, v_uv + vec2(float(x), float(y)) * u_smallTexel * 1.6).rgb;
    b /= 25.0;
    float m = u_maskReady > 0.5 ? smoothstep(0.35, 0.7, texture2D(u_mask, v_uv).r) : 1.0;
    c = mix(b, c, m);
  } else if (u_mode == 2) {
    vec3 s = (texture2D(u_frame, v_uv + vec2(u_texel.x, 0.0)).rgb + texture2D(u_frame, v_uv - vec2(u_texel.x, 0.0)).rgb + texture2D(u_frame, v_uv + vec2(0.0, u_texel.y)).rgb + texture2D(u_frame, v_uv - vec2(0.0, u_texel.y)).rgb) * 0.25;
    c = mix(c, s, 0.45) * 1.05; c = (c - 0.5) * 0.95 + 0.5; c = sat(c, 1.06);
  } else if (u_mode == 3) {
    c = c * 1.45; c = (c - 0.5) * 1.12 + 0.5; c = sat(c, 1.1);
  } else if (u_mode == 4) {
    c = vec3(c.r * 1.08 + 0.03, c.g + 0.01, c.b * 0.86); c = sat(c, 1.15);
  } else if (u_mode == 5) {
    c = vec3(c.r * 0.92, c.g, c.b * 1.1 + 0.02);
  } else if (u_mode == 6) {
    float l = dot(c, vec3(0.299, 0.587, 0.114)); c = vec3((l - 0.5) * 1.08 + 0.5);
  } else if (u_mode == 7) {
    c = sat(c, 1.55); c = (c - 0.5) * 1.08 + 0.5;
  }
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}
function texture(gl: WebGLRenderingContext): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

/**
 * The effect pipeline of one call. `track` (the changed picture) never changes while it lives; setEffect() and
 * setSource() (after flipping / reopening the camera) are cheap. pause() stops drawing (no effect chosen).
 */
export class EffectPipeline {
  readonly track: MediaStreamTrack;
  effect: CameraEffect = 'none';
  private raw: MediaStreamTrack;
  private readonly video = document.createElement('video');
  private readonly canvas = document.createElement('canvas');
  private readonly small = document.createElement('canvas');
  private readonly smallCtx: CanvasRenderingContext2D;
  private readonly gl: WebGLRenderingContext;
  private readonly uniforms: Record<string, WebGLUniformLocation | null> = {};
  private readonly frameTex: WebGLTexture;
  private readonly smallTex: WebGLTexture;
  private readonly maskTex: WebGLTexture;
  private maskBytes: Uint8Array | null = null;
  private maskReady = false;
  private segmenter: Segmenter | null = null;
  private frames = 0;
  private running = false;
  private disposed = false;
  private timer = 0;

  constructor(raw: MediaStreamTrack, private readonly onProblem: (message: string) => void) {
    this.raw = raw;
    this.video.muted = true; this.video.playsInline = true; this.video.autoplay = true;
    this.video.srcObject = new MediaStream([raw]);
    void this.video.play().catch(() => {});
    this.small.width = SMALL_W; this.small.height = SMALL_H;
    this.smallCtx = this.small.getContext('2d', { willReadFrequently: false })!;
    this.sizeCanvas(raw.getSettings().width || 640, raw.getSettings().height || 480);
    const gl = this.canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('This phone can\'t draw camera effects.');
    this.gl = gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Camera effects could not start.');
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    for (const name of ['u_frame', 'u_small', 'u_mask', 'u_mode', 'u_texel', 'u_smallTexel', 'u_maskReady']) this.uniforms[name] = gl.getUniformLocation(program, name);
    this.frameTex = texture(gl); this.smallTex = texture(gl); this.maskTex = texture(gl);
    gl.uniform1i(this.uniforms.u_frame, 0); gl.uniform1i(this.uniforms.u_small, 1); gl.uniform1i(this.uniforms.u_mask, 2);
    gl.uniform2f(this.uniforms.u_smallTexel, 1 / SMALL_W, 1 / SMALL_H);
    this.canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); this.fail('The camera effect stopped. Your normal camera is shown.', 'context lost'); });
    this.track = this.canvas.captureStream(FPS).getVideoTracks()[0];
    log('pipeline ready', { width: this.canvas.width, height: this.canvas.height });
  }

  private sizeCanvas(width: number, height: number) {
    const scale = Math.min(1, MAX_SIDE / Math.max(1, Math.min(width, height)));
    const w = Math.max(2, Math.round((width * scale) / 2) * 2);
    const h = Math.max(2, Math.round((height * scale) / 2) * 2);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; this.gl?.viewport(0, 0, w, h); }
  }

  /** After flipping / reopening the camera: same output track, new camera picture. */
  setSource(raw: MediaStreamTrack) {
    if (this.disposed || raw === this.raw) return;
    this.raw = raw;
    this.video.srcObject = new MediaStream([raw]);
    void this.video.play().catch(() => {});
    this.maskReady = false;
    log('camera changed');
  }
  get source() { return this.raw; }

  /** Change the effect (cheap). Background blur loads its model the first time (the picture stays normal meanwhile). */
  setEffect(effect: CameraEffect) {
    if (this.disposed) return;
    this.effect = effect;
    if (effect === 'blur' && !this.segmenter) {
      void loadSegmenter().then(segmenter => { if (!this.disposed) this.segmenter = segmenter; })
        .catch(error => { if (this.effect === 'blur') this.fail('Background blur isn\'t available on this phone right now. Your normal camera is shown.', error); });
    }
  }

  resume() {
    if (this.disposed || this.running) return;
    this.running = true;
    // A steady timer (proven in Android's WebView, keeps going when the call screen is covered).
    this.timer = window.setInterval(() => this.draw(), Math.round(1000 / FPS));
  }

  pause() {
    this.running = false;
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  private fail(message: string, detail: unknown) {
    warn(message, detail);
    this.effect = 'none';
    this.onProblem(message);
  }

  private draw() {
    if (this.disposed || this.video.readyState < 2 || !this.video.videoWidth) return;
    const gl = this.gl;
    try {
      this.sizeCanvas(this.video.videoWidth, this.video.videoHeight);
      const mode = MODE[this.effect];
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.video);
      if (mode === 1) this.updateBlurSources();
      gl.uniform1i(this.uniforms.u_mode, mode);
      gl.uniform2f(this.uniforms.u_texel, 1.5 / this.canvas.width, 1.5 / this.canvas.height);
      gl.uniform1f(this.uniforms.u_maskReady, mode === 1 && this.maskReady ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.frames += 1;
    } catch (error) {
      this.fail('The camera effect stopped. Your normal camera is shown.', error);
    }
  }

  /** Background blur: the small picture (blurred in the shader) and, every third frame, the person mask. */
  private updateBlurSources() {
    const gl = this.gl;
    this.smallCtx.drawImage(this.video, 0, 0, SMALL_W, SMALL_H);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.smallTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.small);
    if (!this.segmenter || this.frames % SEGMENT_EVERY !== 0) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.maskTex); return; }
    const result = this.segmenter.segmentForVideo(this.small, performance.now());
    try {
      const mask = result.confidenceMasks?.[0];
      if (!mask) return;
      const values = mask.getAsFloat32Array();
      if (!this.maskBytes || this.maskBytes.length !== values.length) this.maskBytes = new Uint8Array(values.length);
      for (let i = 0; i < values.length; i += 1) this.maskBytes[i] = Math.round(values[i] * 255);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, mask.width, mask.height, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, this.maskBytes);
      this.maskReady = true;
    } finally { result.close(); }
  }

  /** End of the call: free everything (the camera itself is stopped by the call). */
  dispose() {
    if (this.disposed) return;
    this.pause();
    this.disposed = true;
    this.track.stop();
    this.video.pause();
    this.video.srcObject = null;
    const gl = this.gl;
    for (const tex of [this.frameTex, this.smallTex, this.maskTex]) gl.deleteTexture(tex);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    log('pipeline closed', { frames: this.frames });
  }
}

/**
 * The same pipeline as a LiveKit processor, for group calls (Echat Conference): made once with
 * localVideoTrack.setProcessor(); later effects only call setEffect().
 */
export function effectProcessor(effect: Exclude<CameraEffect, 'none'>, onProblem: (message: string) => void = () => {}) {
  let pipeline: EffectPipeline | null = null;
  let wanted: CameraEffect = effect;
  const processor = {
    name: 'echat-effects',
    processedTrack: undefined as MediaStreamTrack | undefined,
    async init(opts: { track: MediaStreamTrack }) {
      pipeline = new EffectPipeline(opts.track, onProblem);
      pipeline.setEffect(wanted);
      pipeline.resume();
      processor.processedTrack = pipeline.track;
    },
    async restart(opts: { track: MediaStreamTrack }) { pipeline?.setSource(opts.track); },
    async destroy() { pipeline?.dispose(); pipeline = null; processor.processedTrack = undefined; },
    setEffect(next: CameraEffect) { wanted = next; pipeline?.setEffect(next); },
  };
  return processor;
}
