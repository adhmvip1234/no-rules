
/* ==== src/core/util.js ==== */
/* NO RULES — core/util.js
   Shared math, deterministic RNG and small helpers. No dependencies. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  const U = {
    clamp(v, a, b) { return v < a ? a : v > b ? b : v; },
    lerp(a, b, t) { return a + (b - a) * t; },
    smoothstep(a, b, x) { const t = U.clamp((x - a) / (b - a || 1e-6), 0, 1); return t * t * (3 - 2 * t); },
    /* frame-rate independent exponential approach */
    damp(a, b, lambda, dt) { return U.lerp(a, b, 1 - Math.exp(-lambda * dt)); },
    wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; },
    sign(v) { return v < 0 ? -1 : v > 0 ? 1 : 0; },
    fmt(v, d) { return Number(v).toFixed(d === undefined ? 1 : d); },
    now() { return (performance && performance.now ? performance.now() : Date.now()); },

    /* 32-bit integer hash — used for deterministic world generation */
    hash2(x, y) {
      let h = (x | 0) * 374761393 + (y | 0) * 668265263;
      h = (h ^ (h >>> 13)) * 1274126177;
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    },
    /* smooth value noise in 2D, range 0..1 */
    noise2(x, y) {
      const xi = Math.floor(x), yi = Math.floor(y);
      const xf = x - xi, yf = y - yi;
      const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      const a = U.hash2(xi, yi), b = U.hash2(xi + 1, yi), c = U.hash2(xi, yi + 1), d = U.hash2(xi + 1, yi + 1);
      return U.lerp(U.lerp(a, b, u), U.lerp(c, d, u), v);
    },
    fbm(x, y, oct) {
      let s = 0, amp = 0.5, f = 1;
      for (let i = 0; i < (oct || 4); i++) { s += amp * U.noise2(x * f, y * f); f *= 2; amp *= 0.5; }
      return s;
    },

    /* deterministic PRNG (mulberry32) */
    rng(seed) {
      let a = seed >>> 0;
      const f = function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      f.range = (lo, hi) => lo + f() * (hi - lo);
      f.int = (lo, hi) => Math.floor(lo + f() * (hi - lo + 1));
      f.pick = (arr) => arr[Math.floor(f() * arr.length)];
      return f;
    },

    /* distance from point to axis-aligned box (0 when inside) */
    boxDist(px, pz, box) {
      const dx = Math.max(box.minX - px, 0, px - box.maxX);
      const dz = Math.max(box.minZ - pz, 0, pz - box.maxZ);
      return Math.hypot(dx, dz);
    },

    /* simple easing */
    easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); },
    easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  };

  NR.util = U;
  NR.log = function (tag, msg, data) {
    if (window.NR_VERBOSE || NR.debugMode) {
      // eslint-disable-next-line no-console
      console.log('[NR:' + tag + ']', msg, data === undefined ? '' : data);
    }
  };
})();

/* ==== src/core/perf.js ==== */
/* NO RULES — core/perf.js
   Frame timing, GPU counters, and the sample log that feeds the debug overlay
   and PERFORMANCE_REPORT.md. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  const P = {
    renderer: null,
    fps: 0,            // smoothed frames per second
    frameMs: 0,        // smoothed frame time
    worstFps: 999,
    calls: 0, tris: 0, programs: 0, textures: 0, geometries: 0,
    drawSamples: 0,
    cpuMs: 0,          // time spent inside our update phase
    physicsMs: 0,
    visibleObjects: 0,
    chunksLoaded: 0,
    regionName: '',
    history: [],       // {t, fps, ms, calls, tris, vis}
    _acc: 0, _frames: 0, _worstAcc: 0, _worstFrames: 0, _sampAcc: 0,
    started: 0,

    init(renderer) {
      this.renderer = renderer;
      this.started = NR.util.now();
      this.history.length = 0;
    },

    beginFrame() { this._t0 = NR.util.now(); },
    endCpu() { this.cpuMs = NR.util.now() - this._t0; },

    tick(dt, extra) {
      if (dt <= 0) return;
      // rolling window of real frame times: robust against rAF bursts
      if (!this._ring) { this._ring = new Float32Array(90); this._ringN = 0; this._ringSum = 0; this._ringI = 0; }
      const i = this._ringI++ % 90;
      this._ringSum -= this._ring[i];
      this._ring[i] = dt;
      this._ringSum += dt;
      if (this._ringN < 90) this._ringN++;
      const avg = this._ringSum / this._ringN;
      this.fps = avg > 0 ? 1 / avg : 0;
      this.frameMs = avg * 1000;

      this._acc += dt; this._frames++;
      if (dt * 1000 > this._worstAcc) this._worstAcc = dt * 1000;
      this._worstFrames++;
      if (this._acc >= 1) {
        this.worstFps = Math.min(this.worstFps, 1000 / this._worstAcc);
        this._acc = 0; this._frames = 0; this._worstAcc = 0; this._worstFrames = 0;
      }

      if (this.renderer) {
        const info = this.renderer.info;
        this.calls = info.render.calls;
        this.tris = info.render.triangles;
        this.programs = info.programs ? info.programs.length : 0;
        this.textures = info.memory.textures;
        this.geometries = info.memory.geometries;
      }
      if (extra) {
        if (extra.visible !== undefined) this.visibleObjects = extra.visible;
        if (extra.chunks !== undefined) this.chunksLoaded = extra.chunks;
        if (extra.region) this.regionName = extra.region;
        if (extra.physicsMs !== undefined) this.physicsMs = extra.physicsMs;
      }

      // 4 samples per second for the report
      this._sampAcc += dt;
      if (this._sampAcc >= 0.25) {
        this._sampAcc = 0;
        this.history.push({
          t: Math.round((NR.util.now() - this.started) / 100) / 10,
          fps: Math.round(this.fps * 10) / 10,
          ms: Math.round(this.frameMs * 100) / 100,
          calls: this.calls, tris: this.tris, vis: this.visibleObjects,
          chunks: this.chunksLoaded, region: this.regionName
        });
        if (this.history.length > 1200) this.history.shift();
      }
    },

    /* summary over a window (seconds, default all) */
    summary(windowSec) {
      const h = windowSec ? this.history.filter(s => s.t > (this.history[this.history.length - 1] || { t: 0 }).t - windowSec) : this.history;
      if (!h.length) return null;
      let fps = 0, minFps = 1e9, ms = 0, calls = 0, tris = 0, vis = 0;
      for (const s of h) { fps += s.fps; minFps = Math.min(minFps, s.fps); ms += s.ms; calls += s.calls; tris += s.tris; vis += s.vis; }
      const n = h.length;
      return {
        samples: n, avgFps: Math.round(fps / n * 10) / 10, minFps: Math.round(minFps * 10) / 10,
        avgMs: Math.round(ms / n * 100) / 100, avgCalls: Math.round(calls / n),
        avgTris: Math.round(tris / n), avgVisible: Math.round(vis / n)
      };
    },

    snapshot() {
      return {
        fps: Math.round(this.fps * 10) / 10, frameMs: Math.round(this.frameMs * 100) / 100,
        calls: this.calls, tris: this.tris, visible: this.visibleObjects, chunks: this.chunksLoaded,
        textures: this.textures, geometries: this.geometries, programs: this.programs,
        cpuMs: Math.round(this.cpuMs * 100) / 100, physicsMs: Math.round(this.physicsMs * 100) / 100,
        region: this.regionName
      };
    }
  };

  NR.perf = P;
})();

/* ==== src/core/quality.js ==== */
/* NO RULES — core/quality.js
   Device capability detection, the LOW/MEDIUM/HIGH/ULTRA/AUTO profiles, the
   adaptive controller (hysteresis + stability windows) and dynamic resolution. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const PROFILES = {
    LOW: {
      name: 'LOW', pixelRatio: 0.75, shadow: { enabled: false, size: 512, type: 'BasicShadowMap', dist: 45 },
      viewDist: 230, lodFar: 120, density: 0.35, npcMax: 10, chunkBudget: 1, tex: 128, aniso: 1,
      occlusion: false, particles: 140, shadowCast: 0, lightQuality: 0, fx: 0, grass: 0
    },
    MEDIUM: {
      name: 'MEDIUM', pixelRatio: 1.0, shadow: { enabled: true, size: 1024, type: 'PCFShadowMap', dist: 90 },
      viewDist: 400, lodFar: 210, density: 0.6, npcMax: 22, chunkBudget: 2, tex: 256, aniso: 2,
      occlusion: true, particles: 340, shadowCast: 1, lightQuality: 1, fx: 1, grass: 0.4
    },
    HIGH: {
      name: 'HIGH', pixelRatio: 1.25, shadow: { enabled: true, size: 2048, type: 'PCFSoftShadowMap', dist: 150 },
      viewDist: 650, lodFar: 340, density: 0.85, npcMax: 40, chunkBudget: 3, tex: 512, aniso: 4,
      occlusion: true, particles: 640, shadowCast: 2, lightQuality: 2, fx: 2, grass: 0.8
    },
    ULTRA: {
      name: 'ULTRA', pixelRatio: 2.0, shadow: { enabled: true, size: 4096, type: 'PCFSoftShadowMap', dist: 230 },
      viewDist: 950, lodFar: 480, density: 1.0, npcMax: 60, chunkBudget: 4, tex: 1024, aniso: 8,
      occlusion: true, particles: 1100, shadowCast: 3, lightQuality: 3, fx: 3, grass: 1
    }
  };

  const Q = {
    PROFILES,
    levels: ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'],
    device: {},
    state: {
      level: 'AUTO',       // requested level
      autoBase: 'MEDIUM',  // what AUTO adapts around
      active: 'MEDIUM',    // profile actually applied
      renderScale: 1,      // dynamic resolution multiplier (0.5..1)
      targetFps: 60,
      dynRes: true,
      debug: false,
      overrides: {}        // manual per-setting overrides from the settings sheet
    },
    listeners: [],
    _downTimer: 0, _upTimer: 0, _stable: 0, _benchDone: false,
    _lastStepAt: 0,

    /* ---------- device detection ---------- */
    detect() {
      const d = { webgl2: false, gpu: 'unknown', cores: navigator.hardwareConcurrency || 2, mem: navigator.deviceMemory || 0, dpr: window.devicePixelRatio || 1, maxTex: 0, mobile: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent), screen: [screen.width, screen.height] };
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2');
        d.webgl2 = !!gl;
        const g = gl || c.getContext('webgl');
        if (g) {
          d.maxTex = g.getParameter(g.MAX_TEXTURE_SIZE);
          const ext = g.getExtension('WEBGL_debug_renderer_info');
          if (ext) d.gpu = g.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'unknown';
          const lose = g.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
        }
      } catch (e) { /* keep defaults */ }
      d.gpu = String(d.gpu).replace(/\s+/g, ' ').slice(0, 90);
      d.software = /SwiftShader|llvmpipe|Software/i.test(d.gpu);
      // a coarse score used only to pick the *starting* profile; the runtime
      // controller then adapts from measured frame times.
      let score = 0;
      if (d.webgl2) score += 2; else score -= 3;
      if (d.software) score -= 4;
      if (d.maxTex >= 8192) score += 1;
      if (d.cores >= 8) score += 1; else if (d.cores >= 4) score += 0.5;
      if (d.mem && d.mem >= 8) score += 1;
      if (d.mobile) score -= 1;
      if (/RTX|Radeon RX|Apple M|GTX 1[6-9]|GTX 2|GTX 3|RTX|Arc A/.test(d.gpu)) score += 2;
      d.score = score;
      d.startProfile = score >= 5 ? 'ULTRA' : score >= 3 ? 'HIGH' : score >= 0 ? 'MEDIUM' : 'LOW';
      this.device = d;
      return d;
    },

    init(renderer, scene, camera) {
      this.renderer = renderer; this.scene = scene; this.camera = camera;
      this.detect();
      this.state.autoBase = this.device.startProfile;
      this.apply();
      return this.device;
    },

    /* current effective profile: base profile with manual overrides folded in */
    profile() {
      const base = PROFILES[this.state.active] || PROFILES.MEDIUM;
      const o = this.state.overrides;
      const p = Object.assign({}, base, { shadow: Object.assign({}, base.shadow) });
      if (o.shadow !== undefined) {
        p.shadow.enabled = o.shadow > 0;
        p.shadow.size = [512, 1024, 2048, 4096][o.shadow];
        p.shadow.dist = [40, 90, 150, 230][o.shadow];
        p.shadow.type = o.shadow >= 2 ? 'PCFSoftShadowMap' : 'PCFShadowMap';
      }
      if (o.tex !== undefined) p.tex = [128, 256, 512, 1024][o.tex];
      if (o.view !== undefined) p.viewDist = [200, 400, 650, 950][o.view];
      if (o.density !== undefined) p.density = [0.3, 0.55, 0.8, 1][o.density];
      if (o.fx !== undefined) p.fx = o.fx;
      if (o.light !== undefined) p.lightQuality = o.light;
      return p;
    },

    setLevel(level) {
      this.state.level = level;
      if (level === 'AUTO') this.state.active = this.state.autoBase;
      else this.state.active = level;
      this.state.renderScale = 1;
      this.apply();
    },

    setOverride(key, value) {
      if (value === null || value === undefined) delete this.state.overrides[key];
      else this.state.overrides[key] = value;
      this.apply();
    },

    apply() {
      const r = this.renderer; if (!r) return;
      const p = this.profile();
      // renderer-wide
      const maxPR = Math.min(p.pixelRatio, this.device.dpr || 1.5);
      r.setPixelRatio(Math.max(0.5, maxPR * this.state.renderScale));
      r.shadowMap.enabled = p.shadow.enabled;
      const sm = THREE[ p.shadow.type ] || THREE.PCFShadowMap;
      if (r.shadowMap.type !== sm) { r.shadowMap.type = sm; r.shadowMap.needsUpdate = true; }
      if (this.scene) this.scene.fog = new THREE.Fog(0x9fc4d8, p.viewDist * 0.45, p.viewDist);
      if (NR.textures) NR.textures.setQuality(p.tex);
      for (const fn of this.listeners) { try { fn(p); } catch (e) { NR.log('quality', 'listener failed', e); } }
      NR.log('quality', 'applied ' + p.name, p);
    },

    onChange(fn) { this.listeners.push(fn); },

    /* ---------- adaptive controller ---------- */
    update(dt) {
      const s = this.state;
      if (s.level !== 'AUTO') return;
      const fps = NR.perf.fps;
      if (!fps || fps < 5) return;
      const target = s.targetFps;
      const now = NR.util.now();

      // never adjust more than once every 1.5s: hysteresis + stability window
      if (now - this._lastStepAt < 1500) return;

      if (fps < target * 0.82) {
        this._downTimer += dt; this._upTimer = 0;
        if (this._downTimer > 1.6) {
          this._downTimer = 0; this._step(-1);
        }
      } else if (fps > target * 1.02) {
        this._upTimer += dt; this._downTimer = 0;
        if (this._upTimer > 6) { this._upTimer = 0; this._step(1); }
      } else { this._downTimer = 0; this._upTimer = 0; }
    },

    _step(dir) {
      const s = this.state, idx = this.levels.indexOf(s.active);
      this._lastStepAt = NR.util.now();
      if (dir < 0) {
        // first drop internal resolution, then the profile
        if (s.dynRes && s.renderScale > 0.56) {
          s.renderScale = Math.max(0.55, s.renderScale - 0.12);
          this.apply();
          NR.log('quality', 'renderScale -> ' + s.renderScale.toFixed(2));
        } else if (idx > 0) {
          s.active = this.levels[idx - 1]; s.renderScale = 1;
          this.apply();
          NR.log('quality', 'profile -> ' + s.active);
        }
      } else {
        if (idx < this.levels.length - 1 && s.renderScale >= 0.99) {
          s.active = this.levels[idx + 1];
          this.apply();
          NR.log('quality', 'profile -> ' + s.active);
        } else if (s.dynRes && s.renderScale < 0.99) {
          s.renderScale = Math.min(1, s.renderScale + 0.08);
          this.apply();
        }
      }
    },

    /* called once after the first seconds of play with measured fps */
    benchmarkResult(avgFps) {
      if (this._benchDone) return;
      this._benchDone = true;
      if (this.state.level !== 'AUTO') return;
      const d = this.device;
      if (d.software) { this.state.autoBase = 'LOW'; }
      else if (avgFps < 28) this.state.autoBase = 'LOW';
      else if (avgFps < 45) this.state.autoBase = 'MEDIUM';
      else if (avgFps < 58) this.state.autoBase = 'HIGH';
      else this.state.autoBase = 'ULTRA';
      this.state.active = this.state.autoBase;
      this.apply();
      NR.log('quality', 'benchmark -> ' + this.state.autoBase + ' (' + avgFps.toFixed(1) + ' fps)');
    },

    info() {
      const d = this.device, p = this.profile();
      return {
        gpu: d.gpu, webgl2: d.webgl2, cores: d.cores, mem: d.mem, dpr: d.dpr, software: !!d.software,
        level: this.state.level, active: p.name, renderScale: Math.round(this.state.renderScale * 100) / 100,
        pixelRatio: this.renderer ? this.renderer.getPixelRatio() : 0, viewDist: p.viewDist, targetFps: this.state.targetFps
      };
    }
  };

  NR.quality = Q;
})();

/* ==== src/core/textures.js ==== */
/* NO RULES — core/textures.js
   Procedural texture library. Every texture is generated in-engine on a canvas,
   cached by name+resolution, and rebuilt when the quality profile changes
   (texture quality/streaming). Nothing is loaded over the network. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const T = {
    quality: 256,
    cache: new Map(),
    _aniso: 1,
    stats: { generated: 0, disposed: 0, bytes: 0 },

    setQuality(px) {
      if (px === this.quality) return;
      this.quality = px;
      this.clear();
    },
    setAnisotropy(a) { this._aniso = a; },
    clear() { this.disposeAll(); },

    disposeAll() {
      for (const tex of this.cache.values()) { tex.dispose(); this.stats.disposed++; }
      this.cache.clear(); this.stats.bytes = 0;
    },

    get(name, opts) {
      const key = name + '|' + this.quality;
      let tex = this.cache.get(key);
      if (tex) return tex;
      const gen = GENERATORS[name] || GENERATORS.concrete;
      const size = Math.max(32, Math.min(this.quality, 1024));
      tex = gen(size, opts || {});
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = this._aniso;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      this.cache.set(key, tex);
      this.stats.generated++;
      this.stats.bytes += size * size * 4;
      return tex;
    },

    /* a tiny 1x1 white texture for untextured materials */
    white() {
      let t = this.cache.get('__white');
      if (!t) {
        const c = document.createElement('canvas'); c.width = c.height = 2;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 2, 2);
        t = new THREE.CanvasTexture(c); this.cache.set('__white', t);
      }
      return t;
    },

    /* radial sprite used by particle effects */
    sprite() {
      const key = 'sprite';
      let t = this.cache.get(key);
      if (t) return t;
      const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.45, 'rgba(255,255,255,.55)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad; g.fillRect(0, 0, s, s);
      t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      this.cache.set(key, t);
      return t;
    }
  };

  /* ---------- texture generators ---------- */
  function mk(size) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    return { c: c, g: c.getContext('2d') };
  }
  function noiseOverlay(g, size, alpha, scale, tint) {
    const img = g.getImageData(0, 0, size, size);
    const d = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const n = (U.noise2(x / scale, y / scale) - 0.5) * 255 * (alpha / 100);
        const i = (y * size + x) * 4;
        d[i] = U.clamp(d[i] + n + (tint ? tint[0] : 0), 0, 255);
        d[i + 1] = U.clamp(d[i + 1] + n + (tint ? tint[1] : 0), 0, 255);
        d[i + 2] = U.clamp(d[i + 2] + n + (tint ? tint[2] : 0), 0, 255);
      }
    }
    g.putImageData(img, 0, 0);
  }

  const GENERATORS = {
    asphalt(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#8e949c'; g.fillRect(0, 0, size, size);
      // aggregate speckles
      const r = U.rng(1337);
      for (let i = 0; i < size * 4; i++) {
        const v = 80 + r() * 70;
        g.fillStyle = 'rgba(' + v + ',' + v + ',' + (v + 6) + ',' + (0.25 + r() * 0.5) + ')';
        g.fillRect(r() * size, r() * size, 1 + r() * 2, 1 + r() * 2);
      }
      // fine-grained so a 9 m tile repeat does not read as blotches
      noiseOverlay(g, size, 15, 3);
      noiseOverlay(g, size, 9, 1.6);
      return new THREE.CanvasTexture(c);
    },
    concrete(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#b6bbc2'; g.fillRect(0, 0, size, size);
      noiseOverlay(g, size, 34, 12);
      const r = U.rng(77);
      for (let i = 0; i < 40; i++) {
        g.strokeStyle = 'rgba(0,0,0,' + (0.04 + r() * 0.08) + ')';
        g.beginPath(); g.moveTo(r() * size, r() * size); g.lineTo(r() * size, r() * size); g.stroke();
      }
      return new THREE.CanvasTexture(c);
    },
    concreteDark(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#6f757e'; g.fillRect(0, 0, size, size);
      noiseOverlay(g, size, 30, 10);
      return new THREE.CanvasTexture(c);
    },
    brick(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#b98f79'; g.fillRect(0, 0, size, size);
      const bh = size / 16, bw = size / 6;
      for (let row = 0; row < 16; row++) {
        for (let col = -1; col < 7; col++) {
          const off = (row % 2) * bw * 0.5;
          const v = 120 + Math.random() * 40;
          g.fillStyle = 'rgb(' + (v + 30) + ',' + (v - 20) + ',' + (v - 35) + ')';
          g.fillRect(col * bw + off + 1, row * bh + 1, bw - 2, bh - 2);
        }
      }
      noiseOverlay(g, size, 22, 6);
      return new THREE.CanvasTexture(c);
    },
    glass(size) {
      const { c, g } = mk(size);
      const grad = g.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0, '#2b4d63'); grad.addColorStop(0.5, '#4f7d96'); grad.addColorStop(1, '#1d3546');
      g.fillStyle = grad; g.fillRect(0, 0, size, size);
      g.strokeStyle = 'rgba(180,230,255,.35)'; g.lineWidth = Math.max(1, size / 128);
      for (let i = 0; i <= 4; i++) { const p = i * size / 4; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.moveTo(0, p); g.lineTo(size, p); g.stroke(); }
      return new THREE.CanvasTexture(c);
    },
    windows(size) {
      // emissive window grid used on towers (lit/unlit cells)
      const { c, g } = mk(size);
      g.fillStyle = '#05080c'; g.fillRect(0, 0, size, size);
      const cols = 8, rows = 16, cw = size / cols, ch = size / rows;
      const r = U.rng(4242);
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const lit = r() > 0.45;
        const warm = r() > 0.6;
        g.fillStyle = lit ? (warm ? 'rgba(255,214,150,' + (0.55 + r() * 0.45) + ')' : 'rgba(150,225,255,' + (0.45 + r() * 0.4) + ')') : 'rgba(12,20,30,.9)';
        g.fillRect(x * cw + cw * 0.16, y * ch + ch * 0.18, cw * 0.68, ch * 0.5);
      }
      return new THREE.CanvasTexture(c);
    },
    sand(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#d9bd86'; g.fillRect(0, 0, size, size);
      noiseOverlay(g, size, 18, 20);
      // ripples
      g.strokeStyle = 'rgba(160,130,80,.22)'; g.lineWidth = Math.max(1, size / 220);
      for (let i = 0; i < 14; i++) {
        g.beginPath();
        for (let x = 0; x <= size; x += 4) {
          const y = (i / 14) * size + Math.sin((x / size) * Math.PI * 6 + i) * (size / 90);
          x === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
        g.stroke();
      }
      return new THREE.CanvasTexture(c);
    },
    rock(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#6d6257'; g.fillRect(0, 0, size, size);
      const r = U.rng(909);
      for (let i = 0; i < 90; i++) {
        const v = 70 + r() * 60;
        g.fillStyle = 'rgba(' + v + ',' + (v - 8) + ',' + (v - 18) + ',' + (0.15 + r() * 0.4) + ')';
        g.beginPath(); g.ellipse(r() * size, r() * size, 2 + r() * size / 8, 1 + r() * size / 12, r() * 6, 0, 6.3); g.fill();
      }
      noiseOverlay(g, size, 30, 5);
      return new THREE.CanvasTexture(c);
    },
    grass(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#3f6b34'; g.fillRect(0, 0, size, size);
      const r = U.rng(21);
      for (let i = 0; i < size * 2; i++) {
        const v = 50 + r() * 70;
        g.strokeStyle = 'rgba(' + (v * 0.55) + ',' + v + ',' + (v * 0.4) + ',' + (0.3 + r() * 0.5) + ')';
        g.beginPath(); const x = r() * size, y = r() * size;
        g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 4, y - 3 - r() * 5); g.stroke();
      }
      noiseOverlay(g, size, 18, 9);
      return new THREE.CanvasTexture(c);
    },
    dirt(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#6b5238'; g.fillRect(0, 0, size, size);
      noiseOverlay(g, size, 34, 7);
      return new THREE.CanvasTexture(c);
    },
    metal(size) {
      const { c, g } = mk(size);
      const grad = g.createLinearGradient(0, 0, 0, size);
      grad.addColorStop(0, '#8e98a5'); grad.addColorStop(0.5, '#5d6772'); grad.addColorStop(1, '#7d8794');
      g.fillStyle = grad; g.fillRect(0, 0, size, size);
      noiseOverlay(g, size, 12, 14);
      g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1;
      for (let y = 0; y < size; y += size / 16) { g.beginPath(); g.moveTo(0, y); g.lineTo(size, y); g.stroke(); }
      return new THREE.CanvasTexture(c);
    },
    neon(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#0a0f18'; g.fillRect(0, 0, size, size);
      const r = U.rng(31415);
      for (let i = 0; i < 18; i++) {
        const hue = Math.floor(r() * 360);
        g.fillStyle = 'hsla(' + hue + ',100%,65%,' + (0.5 + r() * 0.5) + ')';
        const x = r() * size, y = r() * size, w = 2 + r() * size / 10;
        g.fillRect(x, y, w, size / 90);
      }
      return new THREE.CanvasTexture(c);
    },
    tile(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#cfd6de'; g.fillRect(0, 0, size, size);
      g.strokeStyle = 'rgba(90,100,110,.5)'; g.lineWidth = Math.max(1, size / 200);
      const n = 4;
      for (let i = 0; i <= n; i++) { const p = i * size / n; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.moveTo(0, p); g.lineTo(size, p); g.stroke(); }
      noiseOverlay(g, size, 10, 18);
      return new THREE.CanvasTexture(c);
    },
    wood(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#7a5334'; g.fillRect(0, 0, size, size);
      const r = U.rng(55);
      for (let i = 0; i < 30; i++) {
        g.strokeStyle = 'rgba(60,35,18,' + (0.1 + r() * 0.25) + ')';
        g.lineWidth = 1 + r() * 2;
        g.beginPath();
        const y = r() * size;
        g.moveTo(0, y);
        g.bezierCurveTo(size * 0.3, y + (r() - 0.5) * 8, size * 0.7, y + (r() - 0.5) * 8, size, y + (r() - 0.5) * 4);
        g.stroke();
      }
      return new THREE.CanvasTexture(c);
    },
    water(size) {
      const { c, g } = mk(size);
      g.fillStyle = '#1b4a63'; g.fillRect(0, 0, size, size);
      const r = U.rng(8);
      for (let i = 0; i < 26; i++) {
        g.strokeStyle = 'rgba(190,235,255,' + (0.05 + r() * 0.16) + ')';
        g.lineWidth = 1 + r() * 2;
        g.beginPath();
        const y = r() * size;
        g.moveTo(0, y);
        for (let x = 0; x <= size; x += size / 8) g.lineTo(x, y + Math.sin(x / 20 + i) * 4);
        g.stroke();
      }
      return new THREE.CanvasTexture(c);
    }
  };

  NR.textures = T;
})();

/* ==== src/core/pool.js ==== */
/* NO RULES — core/pool.js
   Object pooling for particles, effects, temporary props and event objects.
   Avoids per-frame allocation so the garbage collector stays quiet on phones. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  class Pool {
    constructor(factory, reset, initial, max) {
      this.factory = factory; this.reset = reset || function () { };
      this.max = max || 512; this.free = []; this.used = 0; this.created = 0; this.reused = 0;
      for (let i = 0; i < (initial || 0); i++) { this.free.push(this.factory()); this.created++; }
    }
    get() {
      let o;
      if (this.free.length) { o = this.free.pop(); this.reused++; }
      else if (this.created < this.max) { o = this.factory(); this.created++; }
      else { o = this.free.pop() || null; }
      if (!o) return null;
      this.used++;
      if (this.reset) this.reset(o);
      return o;
    }
    put(o) { this.used = Math.max(0, this.used - 1); if (this.free.length < this.max) this.free.push(o); }
    stats() { return { created: this.created, free: this.free.length, used: this.used, reused: this.reused }; }
  }

  NR.pool = {
    Pool: Pool,
    create: function (factory, reset, initial, max) { return new Pool(factory, reset, initial, max); }
  };
})();

/* ==== src/core/spatial.js ==== */
/* NO RULES — core/spatial.js
   Uniform spatial hash used for static colliders (buildings, rocks, platforms)
   and for entity proximity queries (NPCs, vehicles, pickups). Replaces
   "loop over every object" with "loop over the few cells around the query". */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  class SpatialGrid {
    constructor(cellSize) {
      this.cell = cellSize || 24;
      this.map = new Map();
      this.count = 0;
      this._qid = 0;
    }
    _key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }
    insert(obj) {
      // obj needs minX,maxX,minZ,maxZ (AABB footprint)
      const c = this.cell;
      const x0 = Math.floor(obj.minX / c), x1 = Math.floor(obj.maxX / c);
      const z0 = Math.floor(obj.minZ / c), z1 = Math.floor(obj.maxZ / c);
      obj._cells = obj._cells || [];
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = this._key(x, z);
        let a = this.map.get(k);
        if (!a) { a = []; this.map.set(k, a); }
        a.push(obj); obj._cells.push(k);
      }
      this.count++;
      return obj;
    }
    remove(obj) {
      if (!obj._cells) return;
      for (const k of obj._cells) {
        const a = this.map.get(k);
        if (!a) continue;
        const i = a.indexOf(obj);
        if (i >= 0) a.splice(i, 1);
        if (!a.length) this.map.delete(k);
      }
      obj._cells = null;
      this.count--;
    }
    /* query by world-space circle; fills and returns `out` (reused array) */
    query(x, z, radius, out) {
      const res = out || [];
      res.length = 0;
      const c = this.cell;
      const x0 = Math.floor((x - radius) / c), x1 = Math.floor((x + radius) / c);
      const z0 = Math.floor((z - radius) / c), z1 = Math.floor((z + radius) / c);
      const qid = ++this._qid;
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const a = this.map.get(this._key(cx, cz));
          if (!a) continue;
          for (let i = 0; i < a.length; i++) {
            const o = a[i];
            if (o._qid === qid) continue;
            o._qid = qid;
            res.push(o);
          }
        }
      }
      return res;
    }
    /* query by AABB */
    queryBox(minX, maxX, minZ, maxZ, out) {
      const res = out || []; res.length = 0;
      const c = this.cell;
      const x0 = Math.floor(minX / c), x1 = Math.floor(maxX / c);
      const z0 = Math.floor(minZ / c), z1 = Math.floor(maxZ / c);
      const qid = ++this._qid;
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const a = this.map.get(this._key(cx, cz));
          if (!a) continue;
          for (let i = 0; i < a.length; i++) {
            const o = a[i];
            if (o._qid === qid) continue;
            o._qid = qid;
            res.push(o);
          }
        }
      }
      return res;
    }
    clear() { this.map.clear(); this.count = 0; }
    stats() { return { objects: this.count, cells: this.map.size }; }
  }

  NR.SpatialGrid = SpatialGrid;
  NR.spatial = {
    /* static world colliders (buildings, walls, platforms, rocks) */
    world: new SpatialGrid(28),
    /* dynamic query grid used by AI for neighbours */
    dynamic: new SpatialGrid(40),
    reset() { this.world.clear(); this.dynamic.clear(); }
  };
})();

/* ==== src/core/save.js ==== */
/* NO RULES — core/save.js
   IndexedDB persistence for game saves (player position, region, coins,
   missions, items, vehicles, settings) with a localStorage fallback.
   Offline: the game itself needs no network once its files are loaded. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  const DB_NAME = 'no-rules', DB_VER = 1, STORE = 'saves';
  const S = {
    db: null, ready: false, usingFallback: false,
    settings: {
      quality: 'AUTO', shadow: null, tex: null, view: null, density: null, fx: null, light: null,
      res: 100, targetFps: 60, dynRes: true, debug: false, master: 80, music: 55, sfx: 85,
      invertY: false, sensitivity: 1
    },

    loadSettings() {
      try {
        const raw = localStorage.getItem('nr.settings');
        if (raw) Object.assign(this.settings, JSON.parse(raw));
      } catch (e) { /* private mode */ }
      return this.settings;
    },
    saveSettings() {
      try { localStorage.setItem('nr.settings', JSON.stringify(this.settings)); } catch (e) { /* ignore */ }
    },

    init() {
      this.loadSettings();
      return new Promise((resolve) => {
        if (!window.indexedDB) { this.usingFallback = true; this.ready = true; return resolve(false); }
        let settled = false;
        const done = (ok) => { if (!settled) { settled = true; this.ready = true; resolve(ok); } };
        setTimeout(() => { if (!settled) { this.usingFallback = true; done(false); } }, 3000);
        try {
          const req = indexedDB.open(DB_NAME, DB_VER);
          req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
          };
          req.onsuccess = (e) => { this.db = e.target.result; done(true); };
          req.onerror = () => { this.usingFallback = true; done(false); };
        } catch (e) { this.usingFallback = true; done(false); }
      });
    },

    _lsKey(slot) { return 'nr.save.' + slot; },

    write(slot, data) {
      const payload = { data: data, savedAt: Date.now(), version: DB_VER };
      return new Promise((resolve) => {
        if (!this.db) {
          try { localStorage.setItem(this._lsKey(slot), JSON.stringify(payload)); resolve(true); }
          catch (e) { resolve(false); }
          return;
        }
        try {
          const tx = this.db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(payload, slot);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (e) { resolve(false); }
      });
    },

    read(slot) {
      return new Promise((resolve) => {
        if (!this.db) {
          try { const raw = localStorage.getItem(this._lsKey(slot)); resolve(raw ? JSON.parse(raw).data : null); }
          catch (e) { resolve(null); }
          return;
        }
        try {
          const tx = this.db.transaction(STORE, 'readonly');
          const req = tx.objectStore(STORE).get(slot);
          req.onsuccess = () => resolve(req.result ? req.result.data : null);
          req.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      });
    },

    remove(slot) {
      return new Promise((resolve) => {
        if (!this.db) { localStorage.removeItem(this._lsKey(slot)); return resolve(true); }
        try {
          const tx = this.db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).delete(slot);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (e) { resolve(false); }
      });
    }
  };

  NR.save = S;
})();

/* ==== src/core/audio.js ==== */
/* NO RULES — core/audio.js
   All audio is synthesised by the engine at runtime (WebAudio): no downloads,
   nothing to license. Music, wind/rain ambience, footsteps, jumps, coins, UI,
   vehicle engines, event stingers and impacts. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  const A = {
    ctx: null, ready: false, muted: false,
    master: null, musicBus: null, sfxBus: null, ambBus: null,
    volumes: { master: 0.8, music: 0.55, sfx: 0.85 },
    _noise: null, _musicNodes: [], _ambNodes: [], _engine: null,
    _musicTimer: 0, _region: '', _musicStep: 0, _lastStep: 0,

    init() {
      if (this.ready) return true;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try { this.ctx = new AC(); } catch (e) { return false; }
      const c = this.ctx;
      this.master = c.createGain(); this.master.gain.value = this.volumes.master; this.master.connect(c.destination);
      this.musicBus = c.createGain(); this.musicBus.gain.value = this.volumes.music; this.musicBus.connect(this.master);
      this.sfxBus = c.createGain(); this.sfxBus.gain.value = this.volumes.sfx; this.sfxBus.connect(this.master);
      this.ambBus = c.createGain(); this.ambBus.gain.value = 0.5; this.ambBus.connect(this.master);
      // shared noise buffer (2s of pink-ish noise)
      const len = c.sampleRate * 2;
      const buf = c.createBuffer(1, len, c.sampleRate);
      const d = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.96300 * b1 + w * 0.2965164; b2 = 0.57000 * b2 + w * 1.0526913;
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
      }
      this._noise = buf;
      this.ready = true;
      return true;
    },

    resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },

    setVolume(kind, v) {
      this.volumes[kind] = v;
      if (!this.ready) return;
      const t = this.ctx.currentTime;
      if (kind === 'master') this.master.gain.setTargetAtTime(v, t, 0.05);
      if (kind === 'music') this.musicBus.gain.setTargetAtTime(v, t, 0.05);
      if (kind === 'sfx') this.sfxBus.gain.setTargetAtTime(v, t, 0.05);
    },

    /* ---------- one-shot synth voices ---------- */
    tone(freq, dur, type, gain, slideTo, dest) {
      if (!this.ready) return;
      const c = this.ctx, t = c.currentTime;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain === undefined ? 0.25 : gain, t + Math.min(0.02, dur * 0.2));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest || this.sfxBus);
      o.start(t); o.stop(t + dur + 0.02);
    },

    noiseBurst(dur, filterType, freq, q, gain, sweepTo) {
      if (!this.ready) return;
      const c = this.ctx, t = c.currentTime;
      const src = c.createBufferSource(); src.buffer = this._noise;
      const f = c.createBiquadFilter(); f.type = filterType || 'bandpass';
      f.frequency.setValueAtTime(freq || 900, t); f.Q.value = q || 1;
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(gain === undefined ? 0.2 : gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(this.sfxBus);
      src.start(t); src.stop(t + dur + 0.02);
    },

    play(name, opts) {
      if (!this.ready || this.muted) return;
      opts = opts || {};
      switch (name) {
        case 'jump': this.tone(320, 0.16, 'triangle', 0.18, 620); break;
        case 'doublejump': this.tone(480, 0.18, 'triangle', 0.18, 900); break;
        case 'land': this.noiseBurst(0.14, 'lowpass', 420, 0.7, 0.22); break;
        case 'step': this.noiseBurst(0.07, 'bandpass', 260 + Math.random() * 120, 1.2, 0.09); break;
        case 'coin': this.tone(880, 0.09, 'square', 0.14); setTimeout(() => this.tone(1320, 0.12, 'square', 0.12), 70); break;
        case 'ui': this.tone(660, 0.07, 'square', 0.1, 880); break;
        case 'interact': this.tone(520, 0.1, 'sine', 0.16, 760); break;
        case 'deny': this.tone(180, 0.18, 'sawtooth', 0.13, 120); break;
        case 'enter': this.tone(220, 0.22, 'sawtooth', 0.14, 520); break;
        case 'event': {
          const notes = [523, 659, 784, 1046];
          notes.forEach((n, i) => setTimeout(() => this.tone(n, 0.34, 'triangle', 0.16), i * 110));
          break;
        }
        case 'splash': this.noiseBurst(0.4, 'lowpass', 1400, 0.6, 0.3, 300); break;
        case 'hit': this.noiseBurst(0.2, 'bandpass', 200, 0.6, 0.32, 90); break;
        case 'explode': this.noiseBurst(0.7, 'lowpass', 900, 0.5, 0.45, 60); break;
        case 'thunder': this.noiseBurst(1.4, 'lowpass', 600, 0.4, 0.5, 40); break;
        case 'pickup': this.tone(700, 0.12, 'sine', 0.14, 1000); break;
        case 'buy': this.tone(520, 0.1, 'square', 0.13); setTimeout(() => this.tone(780, 0.16, 'square', 0.12), 90); break;
        case 'unlock': [392, 523, 659].forEach((n, i) => setTimeout(() => this.tone(n, 0.28, 'triangle', 0.15), i * 120)); break;
        default: this.tone(440, 0.08, 'sine', 0.1);
      }
    },

    /* ---------- continuous voices ---------- */
    engine(on, opts) {
      if (!this.ready) return;
      if (!on) {
        if (this._engine) {
          const e = this._engine; this._engine = null;
          try {
            e.gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.1);
            e.osc1.stop(this.ctx.currentTime + 0.4); e.osc2.stop(this.ctx.currentTime + 0.4);
          } catch (err) { /* already stopped */ }
        }
        return;
      }
      if (this._engine) return;
      const c = this.ctx, t = c.currentTime;
      const osc1 = c.createOscillator(), osc2 = c.createOscillator();
      const g = c.createGain(), f = c.createBiquadFilter();
      osc1.type = 'sawtooth'; osc2.type = 'square';
      osc1.frequency.value = 60; osc2.frequency.value = 90;
      f.type = 'lowpass'; f.frequency.value = 900; f.Q.value = 2;
      g.gain.value = 0.0001;
      osc1.connect(f); osc2.connect(f); f.connect(g); g.connect(this.sfxBus);
      osc1.start(t); osc2.start(t);
      g.gain.setTargetAtTime(0.12, t, 0.2);
      this._engine = { osc1: osc1, osc2: osc2, gain: g, filter: f };
    },
    engineSpeed(speed01, throttle) {
      if (!this._engine) return;
      const t = this.ctx.currentTime, e = this._engine;
      const f = 50 + speed01 * 180;
      e.osc1.frequency.setTargetAtTime(f, t, 0.08);
      e.osc2.frequency.setTargetAtTime(f * 1.51, t, 0.08);
      e.filter.frequency.setTargetAtTime(600 + speed01 * 2200 + (throttle ? 500 : 0), t, 0.1);
      e.gain.gain.setTargetAtTime(0.07 + speed01 * 0.09 + (throttle ? 0.03 : 0), t, 0.12);
    },

    ambience(kind) {
      if (!this.ready) return;
      const c = this.ctx, t = c.currentTime;
      // fade out existing ambience
      for (const n of this._ambNodes) {
        try { n.gain.gain.setTargetAtTime(0.0001, t, 0.6); n.src.stop(t + 2.4); } catch (e) { }
      }
      this._ambNodes = [];
      if (!kind || kind === 'none') return;
      const src = c.createBufferSource(); src.buffer = this._noise; src.loop = true;
      const f = c.createBiquadFilter(); const g = c.createGain();
      if (kind === 'wind') { f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 0.6; g.gain.value = 0.0; }
      else if (kind === 'rain') { f.type = 'highpass'; f.frequency.value = 1600; g.gain.value = 0.0; }
      else if (kind === 'city') { f.type = 'lowpass'; f.frequency.value = 500; g.gain.value = 0.0; }
      else if (kind === 'cave') { f.type = 'lowpass'; f.frequency.value = 220; g.gain.value = 0.0; }
      else { f.type = 'lowpass'; f.frequency.value = 800; g.gain.value = 0.0; }
      src.connect(f); f.connect(g); g.connect(this.ambBus);
      src.start(t);
      g.gain.setTargetAtTime(kind === 'cave' ? 0.14 : kind === 'rain' ? 0.2 : 0.12, t, 1.2);
      this._ambNodes.push({ src: src, gain: g });
    },

    /* ---------- music ---------- */
    startMusic() {
      if (!this.ready) return;
      if (this._musicTimer) return;
      this._musicStep = 0;
      const self = this;
      this._musicTimer = setInterval(() => self._musicTick(), 480);
    },
    stopMusic() {
      if (this._musicTimer) { clearInterval(this._musicTimer); this._musicTimer = 0; }
    },
    _musicTick() {
      if (!this.ready || this.muted) return;
      const scales = {
        'ZERO CENTER': [220, 261.6, 329.6, 392, 440, 523.3],
        'SKYLAND': [196, 246.9, 293.7, 349.2, 392, 493.9],
        'LOST DUNES': [174.6, 207.7, 261.6, 311.1, 349.2, 415.3],
        'UNDER ZERO': [146.8, 174.6, 196, 220, 261.6, 293.7],
        'FUN ISLAND': [261.6, 329.6, 392, 440, 523.3, 659.3]
      };
      const scale = scales[this._region] || scales['ZERO CENTER'];
      const step = this._musicStep++;
      const c = this.ctx, t = c.currentTime;
      // pad every 8 steps
      if (step % 8 === 0) {
        const root = scale[0] / 2;
        [root, root * 1.5, root * 2].forEach((f, i) => {
          const o = c.createOscillator(), g = c.createGain(), fl = c.createBiquadFilter();
          o.type = 'sine'; o.frequency.value = f * (i === 2 ? 1.002 : 1);
          fl.type = 'lowpass'; fl.frequency.value = 1200;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(0.05, t + 1.2);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 4.2);
          o.connect(fl); fl.connect(g); g.connect(this.musicBus);
          o.start(t); o.stop(t + 4.4);
        });
      }
      // arpeggio
      const n = scale[(step * 3) % scale.length] * (step % 16 < 8 ? 2 : 1);
      const o = c.createOscillator(), g = c.createGain();
      o.type = step % 4 === 0 ? 'triangle' : 'sine';
      o.frequency.value = n;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.035, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      o.connect(g); g.connect(this.musicBus);
      o.start(t); o.stop(t + 0.45);
    },
    setRegion(name) {
      this._region = name;
      const amb = name === 'LOST DUNES' ? 'wind' : name === 'UNDER ZERO' ? 'cave' : name === 'SKYLAND' ? 'wind' : name === 'FUN ISLAND' ? 'city' : 'city';
      this.ambience(amb);
    }
  };

  NR.audio = A;
})();

/* ==== src/core/input.js ==== */
/* NO RULES — core/input.js
   Keyboard + mouse (desktop) and touch (phone): virtual stick, drag-to-look,
   action buttons. Produces a per-frame axis plus one-shot "pressed" edges. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const I = {
    state: {
      forward: 0, back: 0, left: 0, right: 0, run: false, crouch: false,
      jump: false, interact: false, view: false, vehicle: false, drop: false, action: false
    },
    edges: { jump: false, interact: false, view: false, vehicle: false, drop: false, pause: false, debug: false, event: false },
    look: { dx: 0, dy: 0 },
    axis: { x: 0, y: 0 },
    stick: { x: 0, y: 0, active: false },
    touchMode: false,
    pointerLocked: false,
    sensitivity: 1,
    invertY: false,
    handlers: {},
    _keys: {},
    _lookDrag: { active: false, id: -1, x: 0, y: 0 },

    init(opts) {
      opts = opts || {};
      this.handlers = opts;
      const canvas = opts.canvas || document.body;
      this.canvas = canvas;

      /* ---------- keyboard ---------- */
      window.addEventListener('keydown', (e) => {
        const k = e.code || e.key;
        if (this._keys[k]) { if (k === 'Space') e.preventDefault(); return; }
        this._keys[k] = true;
        switch (k) {
          case 'KeyW': case 'ArrowUp': this.state.forward = 1; break;
          case 'KeyS': case 'ArrowDown': this.state.back = 1; break;
          case 'KeyA': case 'ArrowLeft': this.state.left = 1; break;
          case 'KeyD': case 'ArrowRight': this.state.right = 1; break;
          case 'ShiftLeft': case 'ShiftRight': this.state.run = true; break;
          case 'KeyC': case 'ControlLeft': this.state.crouch = true; break;
          case 'Space': this.state.jump = true; this.edges.jump = true; e.preventDefault(); break;
          case 'KeyE': this.state.interact = true; this.edges.interact = true; break;
          case 'KeyV': this.edges.view = true; break;
          case 'KeyF': this.edges.vehicle = true; break;
          case 'KeyQ': this.edges.drop = true; break;
          case 'KeyG': this.edges.event = true; break;
          case 'Escape': this.edges.pause = true; break;
          case 'F1': this.edges.debug = true; e.preventDefault(); break;
          default: break;
        }
        if (opts.onKey) opts.onKey(k, e);
      });
      window.addEventListener('keyup', (e) => {
        const k = e.code || e.key;
        this._keys[k] = false;
        switch (k) {
          case 'KeyW': case 'ArrowUp': this.state.forward = 0; break;
          case 'KeyS': case 'ArrowDown': this.state.back = 0; break;
          case 'KeyA': case 'ArrowLeft': this.state.left = 0; break;
          case 'KeyD': case 'ArrowRight': this.state.right = 0; break;
          case 'ShiftLeft': case 'ShiftRight': this.state.run = false; break;
          case 'KeyC': case 'ControlLeft': this.state.crouch = false; break;
          case 'Space': this.state.jump = false; break;
          case 'KeyE': this.state.interact = false; break;
          default: break;
        }
      });

      /* ---------- mouse ---------- */
      canvas.addEventListener('mousedown', (e) => {
        if (e.button === 0) {
          this._mouseDown = true;
          if (!this.touchMode && !this.pointerLocked && canvas.requestPointerLock) {
            try { canvas.requestPointerLock(); } catch (err) { /* ignore */ }
          }
        }
      });
      window.addEventListener('mouseup', () => { this._mouseDown = false; });
      document.addEventListener('pointerlockchange', () => {
        this.pointerLocked = document.pointerLockElement === canvas;
      });
      window.addEventListener('mousemove', (e) => {
        if (this.pointerLocked || this._mouseDown) {
          this.look.dx += e.movementX || 0;
          this.look.dy += e.movementY || 0;
        }
      });
      canvas.addEventListener('wheel', (e) => {
        if (opts.onWheel) opts.onWheel(Math.sign(e.deltaY));
        e.preventDefault();
      }, { passive: false });

      /* ---------- touch ---------- */
      const isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
      this.touchMode = isTouch && window.matchMedia('(pointer: coarse)').matches;

      const stick = document.getElementById('stick');
      const knob = document.getElementById('stickKnob');
      if (stick) {
        const radius = () => stick.clientWidth * 0.42;
        const move = (t) => {
          const r = stick.getBoundingClientRect();
          let dx = t.clientX - (r.left + r.width / 2);
          let dy = t.clientY - (r.top + r.height / 2);
          const max = radius();
          const len = Math.hypot(dx, dy) || 1;
          const k = Math.min(1, len / max);
          dx = dx / len * k; dy = dy / len * k;
          this.stick.x = dx; this.stick.y = dy;
          knob.style.transform = 'translate(' + (dx * max) + 'px,' + (dy * max) + 'px)';
        };
        stick.addEventListener('pointerdown', (e) => {
          this.stick.active = true; stick.setPointerCapture(e.pointerId); move(e);
        });
        stick.addEventListener('pointermove', (e) => { if (this.stick.active) move(e); });
        const end = () => { this.stick.active = false; this.stick.x = this.stick.y = 0; knob.style.transform = ''; };
        stick.addEventListener('pointerup', end);
        stick.addEventListener('pointercancel', end);
      }

      // look drag anywhere on the right half of the screen
      const lookZone = opts.lookZone || document.getElementById('hud');
      window.addEventListener('pointerdown', (e) => {
        if (!this.touchMode || e.pointerType === 'mouse') return;
        const target = e.target;
        if (target && target.closest && (target.closest('.tbtn') || target.closest('#stick') || target.closest('.sheet'))) return;
        if (e.clientX < window.innerWidth * 0.42) return;
        this._lookDrag = { active: true, id: e.pointerId, x: e.clientX, y: e.clientY };
      });
      window.addEventListener('pointermove', (e) => {
        if (!this._lookDrag.active || e.pointerId !== this._lookDrag.id) return;
        this.look.dx += (e.clientX - this._lookDrag.x) * 1.6;
        this.look.dy += (e.clientY - this._lookDrag.y) * 1.6;
        this._lookDrag.x = e.clientX; this._lookDrag.y = e.clientY;
      });
      const endLook = () => { this._lookDrag.active = false; };
      window.addEventListener('pointerup', endLook);
      window.addEventListener('pointercancel', endLook);

      // action buttons
      const bind = (id, down, up) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.classList.add('on'); down && down(); });
        const off = (e) => { el.classList.remove('on'); up && up(); };
        el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off);
      };
      bind('bJump', () => { this.edges.jump = true; this.state.jump = true; }, () => { this.state.jump = false; });
      bind('bRun', () => { this.state.run = true; }, () => { this.state.run = false; });
      bind('bAct', () => { this.edges.interact = true; });
      bind('bView', () => { this.edges.view = true; });
      bind('bVeh', () => { this.edges.vehicle = true; });
      bind('bCrouch', () => { this.state.crouch = !this.state.crouch; });

      const pauseBtn = document.getElementById('pauseBtn');
      if (pauseBtn) pauseBtn.addEventListener('click', () => { this.edges.pause = true; });

      // expose the touch UI when a coarse pointer is present
      const touchEl = document.getElementById('touch');
      if (touchEl && this.touchMode) touchEl.classList.add('on');
      return this;
    },

    setTouchVisible(v) {
      const el = document.getElementById('touch');
      if (el) el.classList.toggle('on', !!v);
      const p = document.getElementById('pauseBtn');
      if (p) p.classList.toggle('show', !!v);
    },

    /* combine keyboard + stick into a single axis, called once per frame */
    update(dt) {
      let x = (this.state.right ? 1 : 0) - (this.state.left ? 1 : 0);
      let y = (this.state.forward ? 1 : 0) - (this.state.back ? 1 : 0);
      if (this.stick.active || Math.abs(this.stick.x) + Math.abs(this.stick.y) > 0.02) {
        x = this.stick.x; y = -this.stick.y;
        const len = Math.hypot(x, y);
        if (len > 1) { x /= len; y /= len; }
      }
      this.axis.x = x; this.axis.y = y;
      return this.axis;
    },

    consumeLook() {
      const l = { dx: this.look.dx, dy: this.look.dy };
      this.look.dx = 0; this.look.dy = 0;
      return l;
    },
    pressed(name) { const v = !!this.edges[name]; return v; },
    clearEdges() {
      for (const k in this.edges) this.edges[k] = false;
    },
    /* programmatic input for automated tests */
    simulate(action, on) {
      switch (action) {
        case 'forward': this.state.forward = on ? 1 : 0; break;
        case 'back': this.state.back = on ? 1 : 0; break;
        case 'left': this.state.left = on ? 1 : 0; break;
        case 'right': this.state.right = on ? 1 : 0; break;
        case 'run': this.state.run = !!on; break;
        case 'crouch': this.state.crouch = !!on; break;
        case 'jump': if (on) { this.state.jump = true; this.edges.jump = true; } else this.state.jump = false; break;
        case 'interact': if (on) { this.state.interact = true; this.edges.interact = true; } else this.state.interact = false; break;
        case 'vehicle': if (on) this.edges.vehicle = true; break;
        case 'view': if (on) this.edges.view = true; break;
        case 'lookX': this.look.dx += on; break;
        case 'lookY': this.look.dy += on; break;
        default: break;
      }
    }
  };

  NR.input = I;
})();
