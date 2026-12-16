
/* ==== src/world/world.js ==== */
/* NO RULES — world/world.js
   The streamed open world: sky, sun and day/night, weather, water, chunk
   streaming with a Web Worker, frustum + occlusion culling and distance LOD. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const CHUNK = 100;

  const W = {
    scene: null, camera: null, renderer: null,
    chunks: new Map(), queue: [], built: 0, unloaded: 0,
    jumpPads: [],
    group: null,
    timeOfDay: 0.5,           // 0..1 (0 = midnight, 0.5 = noon)
    dayLength: 420,           // seconds per full day
    sun: null, hemi: null, ambient: null, sky: null, sunDisc: null,
    weather: 'clear', weatherTimer: 30, rain: null, sand: null,
    water: null, floodWater: null, waterLevel: 0.35,
    _frustum: new THREE.Frustum(), _projScreen: new THREE.Matrix4(),
    _tmpV: new THREE.Vector3(), _occluders: [], _occFrame: 0,
    workers: [], _workerBusy: [], _jobId: 1, _jobs: new Map(),
    stats: { chunksLoaded: 0, visibleChunks: 0, queued: 0, occluded: 0, drawCalls: 0, builtTotal: 0 },

    init(scene, camera, renderer) {
      this.scene = scene; this.camera = camera; this.renderer = renderer;
      this.group = new THREE.Group(); this.group.name = 'world';
      scene.add(this.group);
      this.jumpPads = [];
      this._buildSky();
      this._buildLights();
      this._buildWater();
      this._buildWeather();
      this._startWorkers();
      this._spawnPlatforms();
      NR.spatial.reset();
      return this;
    },

    /* ---------------- sky + lighting ---------------- */
    _buildSky() {
      const geo = new THREE.SphereGeometry(3000, 24, 16);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          top: { value: new THREE.Color(0x1b3a5c) },
          bottom: { value: new THREE.Color(0x9fc4d8) },
          offset: { value: 200 }, exponent: { value: 0.7 }
        },
        vertexShader: 'varying vec3 vWorld; void main(){ vWorld = (modelMatrix * vec4(position,1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: [
          'uniform vec3 top; uniform vec3 bottom; uniform float offset; uniform float exponent;',
          'varying vec3 vWorld;',
          'void main(){ float h = normalize(vWorld + vec3(0.0, offset, 0.0)).y;',
          '  float t = pow(max(h, 0.0), exponent);',
          '  gl_FragColor = vec4(mix(bottom, top, t), 1.0); }'
        ].join('\n'),
        side: THREE.BackSide, depthWrite: false, fog: false
      });
      this.sky = new THREE.Mesh(geo, mat);
      this.sky.name = 'sky';
      this.sky.frustumCulled = false;
      this.scene.add(this.sky);

      // sun disc
      const discGeo = new THREE.SphereGeometry(60, 12, 8);
      this.sunDisc = new THREE.Mesh(discGeo, new THREE.MeshBasicMaterial({ color: 0xfff3c4, fog: false }));
      this.sunDisc.frustumCulled = false;
      this.scene.add(this.sunDisc);
      // moon
      this.moon = new THREE.Mesh(new THREE.SphereGeometry(34, 10, 8), new THREE.MeshBasicMaterial({ color: 0xdde8ff, fog: false }));
      this.moon.frustumCulled = false;
      this.scene.add(this.moon);
      // stars
      const starGeo = new THREE.BufferGeometry();
      const n = 900, pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const th = Math.random() * Math.PI * 2, ph = Math.acos(Math.random() * 2 - 1);
        const r = 2400;
        pos[i * 3] = Math.sin(ph) * Math.cos(th) * r;
        pos[i * 3 + 1] = Math.abs(Math.cos(ph)) * r * 0.9 + 60;
        pos[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * r;
      }
      starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false, transparent: true, opacity: 0.9, fog: false }));
      this.stars.frustumCulled = false;
      this.scene.add(this.stars);
    },

    _buildLights() {
      const p = NR.quality.profile();
      this.hemi = new THREE.HemisphereLight(0xcfe4ff, 0x6a6152, 1.05);
      this.scene.add(this.hemi);
      this.ambient = new THREE.AmbientLight(0xffffff, 0.34);
      this.scene.add(this.ambient);
      this.sun = new THREE.DirectionalLight(0xfff2d6, 1.5);
      this.sun.castShadow = p.shadow.enabled;
      if (p.shadow.enabled) {
        this.sun.shadow.mapSize.set(p.shadow.size, p.shadow.size);
        const d = p.shadow.dist;
        this.sun.shadow.camera.left = -d; this.sun.shadow.camera.right = d;
        this.sun.shadow.camera.top = d; this.sun.shadow.camera.bottom = -d;
        this.sun.shadow.camera.near = 1; this.sun.shadow.camera.far = d * 4;
        this.sun.shadow.bias = -0.0004;
        this.sun.shadow.normalBias = 2.0;
      }
      this.scene.add(this.sun);
      this.scene.add(this.sun.target);
      // cheap fill light from the opposite side so facades never read as black
      this.fill = new THREE.DirectionalLight(0xa9c6e8, 0.45);
      this.fill.castShadow = false;
      this.scene.add(this.fill);
    },

    _buildWater() {
      const geo = new THREE.PlaneGeometry(1800, 1800, 1, 1);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x2f7ea8, transparent: true, opacity: 0.82, roughness: 0.12, metalness: 0.35,
        map: NR.textures.get('water')
      });
      mat.map.repeat.set(40, 40);
      this.water = new THREE.Mesh(geo, mat);
      const island = NR.regions.byId['fun-island'];
      this.water.position.set(island.cx, 0.4, island.cz);
      this.water.name = 'ocean';
      this.water.receiveShadow = false;
      this.scene.add(this.water);

      // flood plane (raised by the FLOOD CITY event)
      const fgeo = new THREE.PlaneGeometry(2600, 2600, 1, 1);
      fgeo.rotateX(-Math.PI / 2);
      this.floodWater = new THREE.Mesh(fgeo, new THREE.MeshStandardMaterial({
        color: 0x3a6f8c, transparent: true, opacity: 0.66, roughness: 0.2, metalness: 0.3
      }));
      this.floodWater.position.y = -200;
      this.floodWater.visible = false;
      this.floodWater.name = 'flood';
      this.scene.add(this.floodWater);
    },

    _buildWeather() {
      // rain
      const N = 1600;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        pos[i * 3] = (Math.random() - 0.5) * 160;
        pos[i * 3 + 1] = Math.random() * 90;
        pos[i * 3 + 2] = (Math.random() - 0.5) * 160;
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.rain = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xbcd8ff, size: 0.5, transparent: true, opacity: 0.7, sizeAttenuation: true }));
      this.rain.visible = false; this.rain.frustumCulled = false; this.rain.name = 'rain';
      this.scene.add(this.rain);
      // sand
      const M = 900;
      const sgeo = new THREE.BufferGeometry();
      const spos = new Float32Array(M * 3);
      for (let i = 0; i < M; i++) {
        spos[i * 3] = (Math.random() - 0.5) * 200;
        spos[i * 3 + 1] = Math.random() * 40;
        spos[i * 3 + 2] = (Math.random() - 0.5) * 200;
      }
      sgeo.setAttribute('position', new THREE.BufferAttribute(spos, 3));
      this.sand = new THREE.Points(sgeo, new THREE.PointsMaterial({ color: 0xe8d3a0, size: 1.1, transparent: true, opacity: 0.55, sizeAttenuation: true }));
      this.sand.visible = false; this.sand.frustumCulled = false; this.sand.name = 'sand';
      this.scene.add(this.sand);
    },

    /* a guaranteed landing island for the SKYLAND spawn point */
    _spawnPlatforms() {
      const r = NR.regions.byId['skyland'];
      const baseY = NR.regions.heightAt(r.cx, r.cz) + 56;
      const geo = new THREE.CylinderGeometry(22, 21, 1.4, 14);
      const mesh = new THREE.Mesh(geo, NR.props.mat('grass'));
      mesh.position.set(r.cx, baseY, r.cz);
      mesh.receiveShadow = true;
      mesh.name = 'spawn_island';
      this.group.add(mesh);
      const box = { minX: r.cx - 21, maxX: r.cx + 21, minZ: r.cz - 21, maxZ: r.cz + 21, minY: baseY - 2.2, maxY: baseY + 0.7, kind: 'platform' };
      NR.spatial.world.insert(box);
      this._spawnCollider = box;
      // a few small islands around it so the region reads as a sky archipelago
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2, d = 70 + (i % 3) * 45;
        const x = r.cx + Math.cos(a) * d, z = r.cz + Math.sin(a) * d, y = baseY + (i % 4) * 18 - 8;
        const m = new THREE.Mesh(new THREE.CylinderGeometry(9 + i % 3 * 5, 8 + i % 3 * 5, 1.2, 10), NR.props.mat('grass'));
        m.position.set(x, y, z); m.receiveShadow = true; this.group.add(m);
        NR.spatial.world.insert({ minX: x - 9, maxX: x + 9, minZ: z - 9, maxZ: z + 9, minY: y - 2, maxY: y + 0.6, kind: 'platform' });
      }
    },

    /* ---------------- worker pool ---------------- */
    _startWorkers() {
      try {
        const blob = new Blob([NR.gen.workerSource], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const n = Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
        for (let i = 0; i < n; i++) {
          const w = new Worker(url);
          w.onmessage = (e) => this._onLayout(e.data);
          w.onerror = (e) => { NR.log('world', 'worker error', e.message); };
          this.workers.push(w); this._workerBusy.push(false);
        }
        NR.log('world', 'workers ready: ' + n);
      } catch (e) {
        NR.log('world', 'worker unavailable, generating on main thread', e);
        this.workers = [];
      }
    },

    _onLayout(data) {
      const job = this._jobs.get(data.cx + ',' + data.cz);
      if (data.error) { NR.log('world', 'layout error', data.error); }
      if (job) { job.done = true; job.layout = data.error ? null : data; }
      // free a worker slot
      const i = this._workerBusy.indexOf(true);
      if (i >= 0) this._workerBusy[i] = false;
    },

    _requestLayout(cx, cz) {
      const key = cx + ',' + cz;
      if (this._jobs.has(key)) return this._jobs.get(key);
      const region = NR.regions.regionAt(cx * CHUNK + CHUNK / 2, cz * CHUNK + CHUNK / 2);
      const p = NR.quality.profile();
      const args = {
        cx: cx, cz: cz, size: CHUNK, density: p.density,
        regionId: region.id, regionCx: region.cx, regionCz: region.cz, regionRadius: region.radius,
        groundY: NR.regions.heightAt(cx * CHUNK + CHUNK / 2, cz * CHUNK + CHUNK / 2)
      };
      const job = { key: key, cx: cx, cz: cz, done: false, layout: null };
      this._jobs.set(key, job);
      const slot = this._workerBusy.indexOf(false);
      if (this.workers.length && slot >= 0) {
        this._workerBusy[slot] = true;
        this.workers[slot].postMessage(args);
      } else {
        // main-thread fallback (also used when both workers are busy)
        try {
          job.layout = NR.gen.layout(args.cx, args.cz, args.size, args.density, args.regionId, args.regionCx, args.regionCz, args.regionRadius, args.groundY);
        } catch (e) { NR.log('world', 'layout failed', e); }
        job.done = true;
      }
      return job;
    },

    /* ---------------- streaming ---------------- */
    update(dt, playerPos, timeScale) {
      const p = NR.quality.profile();
      const viewDist = p.viewDist;

      /* day / night */
      this.timeOfDay = (this.timeOfDay + (dt * (timeScale === undefined ? 1 : timeScale)) / this.dayLength) % 1;
      this._updateSky(playerPos);

      /* weather */
      this._updateWeather(dt, playerPos);

      /* chunk streaming */
      const pcx = Math.floor(playerPos.x / CHUNK), pcz = Math.floor(playerPos.z / CHUNK);
      const rChunks = Math.ceil(viewDist / CHUNK) + 1;
      const wanted = [];
      for (let dx = -rChunks; dx <= rChunks; dx++) {
        for (let dz = -rChunks; dz <= rChunks; dz++) {
          const cx = pcx + dx, cz = pcz + dz;
          const dist = Math.hypot((cx * CHUNK + CHUNK / 2) - playerPos.x, (cz * CHUNK + CHUNK / 2) - playerPos.z);
          if (dist > viewDist + CHUNK) continue;
          wanted.push({ cx: cx, cz: cz, dist: dist });
        }
      }
      wanted.sort((a, b) => a.dist - b.dist);
      const wantedKeys = new Set(wanted.map(w => w.cx + ',' + w.cz));

      // build queue: nearest first, limited by the profile budget per frame
      let budget = p.chunkBudget;
      for (const w of wanted) {
        if (budget <= 0) break;
        const key = w.cx + ',' + w.cz;
        if (this.chunks.has(key)) continue;
        const job = this._requestLayout(w.cx, w.cz);
        if (job.done && job.layout) {
          const chunk = new NR.Chunk(this, w.cx, w.cz, CHUNK);
          this.group.add(chunk.group);
          chunk.build(job.layout, p);
          this.chunks.set(key, chunk);
          this._jobs.delete(key);
          this.built++; this.stats.builtTotal++;
          budget--;
        }
      }

      // unload what is no longer wanted
      const maxLoaded = 160;
      for (const [key, chunk] of this.chunks) {
        if (!wantedKeys.has(key) || this.chunks.size > maxLoaded) {
          chunk.dispose();
          this.chunks.delete(key);
          this.unloaded++;
        }
      }

      /* per-chunk LOD + frustum + occlusion */
      this._projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this._frustum.setFromProjectionMatrix(this._projScreen);
      let visible = 0, occluded = 0;
      this._occFrame++;
      for (const chunk of this.chunks.values()) {
        chunk.update(dt, playerPos, this._frustum, viewDist, p.lodFar);
        if (chunk.visible) visible++;
      }
      // occlusion culling: a limited number of far chunks are tested each frame
      if (p.occlusion) {
        let tests = 0;
        for (const chunk of this.chunks.values()) {
          if (tests >= 4) break;
          if (!chunk.visible) continue;
          if (chunk.distance < 90) continue;
          if (this._isOccluded(chunk, playerPos)) { chunk.group.visible = false; chunk.visible = false; occluded++; }
          tests++;
        }
      }

      // jump pad animation
      for (const pad of this.jumpPads) {
        if (Math.hypot(pad.x - playerPos.x, pad.z - playerPos.z) > 240) continue;
      }

      this.stats.chunksLoaded = this.chunks.size;
      this.stats.visibleChunks = visible;
      this.stats.occluded = occluded;
      this.stats.queued = this._jobs.size;
      return this.stats;
    },

    /* cheap occlusion test: sample the line from the camera to the chunk
       centre against nearby building boxes from the spatial grid */
    _isOccluded(chunk, camPos) {
      const target = this._tmpV.set(chunk.center.x, camPos.y, chunk.center.z);
      const dir = target.clone().sub(camPos);
      const dist = dir.length();
      if (dist < 60) return false;
      dir.normalize();
      const boxes = NR.spatial.world.query(chunk.center.x, chunk.center.z, 120, this._occluders);
      if (!boxes.length) return false;
      let blocked = 0;
      const steps = 6;
      for (let s = 1; s <= steps; s++) {
        const t = dist * (s / (steps + 1));
        const px = camPos.x + dir.x * t, py = camPos.y + dir.y * t, pz = camPos.z + dir.z * t;
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (b.maxY < py || b.minY > py) continue;
          if (px > b.minX && px < b.maxX && pz > b.minZ && pz < b.maxZ) { blocked++; break; }
        }
      }
      return blocked >= steps * 0.8;
    },

    _updateSky(pos) {
      const t = this.timeOfDay;
      const angle = (t - 0.25) * Math.PI * 2;      // 0.25 = sunrise
      const sunY = Math.sin(angle), sunX = Math.cos(angle);
      const R = 1800;
      this.sun.position.set(pos.x + sunX * R, pos.y + sunY * R, pos.z + 400);
      this.sun.target.position.set(pos.x, pos.y, pos.z);
      this.sun.target.updateMatrixWorld();
      if (this.sun.shadow.camera) {
        const d = this.sun.shadow.camera.right;
        this.sun.shadow.camera.updateProjectionMatrix();
      }
      this.sunDisc.position.set(pos.x + sunX * 1400, pos.y + sunY * 1400, pos.z + 300);
      this.moon.position.set(pos.x - sunX * 1400, pos.y - sunY * 1400, pos.z - 300);

      const day = U.clamp(sunY * 2.2 + 0.25, 0, 1);
      const dusk = U.clamp(1 - Math.abs(sunY) * 3.2, 0, 1);
      const skyTop = new THREE.Color(0x05070f).lerp(new THREE.Color(0x2a5d8c), day);
      const skyBottom = new THREE.Color(0x0a0e18).lerp(new THREE.Color(0xbcd9ea), day);
      skyBottom.lerp(new THREE.Color(0xff9a5c), dusk * 0.55);
      this.sky.material.uniforms.top.value.copy(skyTop);
      this.sky.material.uniforms.bottom.value.copy(skyBottom);
      this.sky.position.set(pos.x, pos.y - 100, pos.z);
      this.stars.material.opacity = U.clamp(1 - day * 1.6, 0, 0.9);
      this.stars.position.set(pos.x, 0, pos.z);

      const sunI = U.clamp(sunY * 3, 0, 1);
      this.sun.intensity = 0.15 + sunI * 1.55;
      if (this.fill) { this.fill.position.set(pos.x - sunX * 900, pos.y + 400, pos.z - 500); this.fill.intensity = 0.18 + day * 0.42; }
      this.sun.color.setHex(0xfff2d6).lerp(new THREE.Color(0xff9a5c), dusk * 0.8);
      this.hemi.intensity = 0.45 + day * 0.95;
      this.ambient.intensity = 0.42 + day * 0.55;
      this.sunDisc.visible = sunY > -0.15;
      this.moon.visible = sunY < 0.15;
      if (this.scene.fog) {
        this.scene.fog.color.copy(skyBottom).lerp(new THREE.Color(0xffffff), 0.08);
        const p = NR.quality.profile();
        this.scene.fog.near = p.viewDist * 0.42;
        this.scene.fog.far = p.viewDist * (this.weather === 'sandstorm' ? 0.55 : 1);
      }
      this.renderer.setClearColor(skyBottom, 1);
    },

    _updateWeather(dt, pos) {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        this.weatherTimer = 45 + Math.random() * 90;
        const region = NR.regions.regionAt(pos.x, pos.z);
        const table = { clear: ['clear', 'clear', 'rain'], 'lost-dunes': ['sandstorm', 'clear', 'clear'], 'under-zero': ['clear'], 'skyland': ['clear', 'rain'] };
        const options = table[region.id] || ['clear', 'rain'];
        this.weather = options[Math.floor(Math.random() * options.length)];
        if (region.id === 'lost-dunes') this.weather = Math.random() > 0.55 ? 'sandstorm' : 'clear';
      }
      const raining = this.weather === 'rain';
      const sanding = this.weather === 'sandstorm';
      this.rain.visible = raining;
      this.sand.visible = sanding;
      if (raining) {
        const arr = this.rain.geometry.attributes.position.array;
        for (let i = 0; i < arr.length; i += 3) {
          arr[i + 1] -= dt * 42;
          if (arr[i + 1] < -6) { arr[i + 1] = 80; arr[i] = (Math.random() - 0.5) * 160; arr[i + 2] = (Math.random() - 0.5) * 160; }
        }
        this.rain.geometry.attributes.position.needsUpdate = true;
        this.rain.position.set(pos.x, pos.y, pos.z);
      }
      if (sanding) {
        const arr = this.sand.geometry.attributes.position.array;
        for (let i = 0; i < arr.length; i += 3) {
          arr[i] += dt * 26;
          if (arr[i] > 100) arr[i] = -100;
        }
        this.sand.geometry.attributes.position.needsUpdate = true;
        this.sand.position.set(pos.x, pos.y, pos.z);
      }
    },

    setQuality(p) {
      // rebuild lighting to match the new shadow settings
      if (this.sun) {
        this.sun.castShadow = p.shadow.enabled;
        if (p.shadow.enabled) {
          this.sun.shadow.mapSize.set(p.shadow.size, p.shadow.size);
          const d = p.shadow.dist;
          this.sun.shadow.camera.left = -d; this.sun.shadow.camera.right = d;
          this.sun.shadow.camera.top = d; this.sun.shadow.camera.bottom = -d;
          this.sun.shadow.camera.updateProjectionMatrix();
          if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
        }
      }
      if (this.scene.fog) { this.scene.fog.near = p.viewDist * 0.42; this.scene.fog.far = p.viewDist; }
    },

    /* the ground the game logic stands on */
    groundAt(x, z) { return NR.regions.heightAt(x, z); },
    waterAt(x, z) { return NR.regions.waterAt(x, z); },

    teleportAway() {
      for (const c of this.chunks.values()) c.dispose();
      this.chunks.clear();
      this._jobs.clear();
      this.jumpPads.length = 0;
    }
  };

  NR.world = W;
  NR.CHUNK_SIZE = CHUNK;
})();

/* ==== src/game/player.js ==== */
/* NO RULES — game/player.js
   The player: a full third-person character with procedural animation, AABB
   physics against the spatial grid, walk/run/jump/double jump/crouch/climb,
   swimming and diving, carrying objects, and first/third person views. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const RADIUS = 0.42, HEIGHT = 1.78, CROUCH_HEIGHT = 1.1;

  const P = {
    state: {
      pos: new THREE.Vector3(0, 3, 40),
      vel: new THREE.Vector3(),
      onGround: false, mode: 'walk', scale: 1, crouching: false,
      jumps: 0, firstPerson: false, carrying: null, climbing: false,
      swimDepth: 0, speed01: 0, sprinting: false, hp: 100, stamina: 100, baseJump: 1, baseSpeed: 1
    },
    group: null, model: null, limbs: {},
    events: { onLand: null, onJump: null, onStep: null, onSwim: null, onEnterWater: null },
    _boxQuery: [], _tmp: new THREE.Vector3(), _stepTimer: 0, _wasInWater: false,
    _collision: { x: false, y: false, z: false, groundY: -1e9 },

    create(scene) {
      const g = new THREE.Group();
      g.name = 'player';
      const skin = NR.props.mat('skin');
      const jacket = NR.props.mat('cloth', { color: 0x2f6df6 });
      const jacketDark = NR.props.mat('cloth', { color: 0x1b3f96 });
      const pants = NR.props.mat('cloth', { color: 0x232a38 });
      const shoe = NR.props.mat('cloth', { color: 0x0e1014 });
      const hairMat = NR.props.mat('cloth', { color: 0x14151a });

      const hips = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.24), pants);
      hips.position.y = 0.9;
      const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.34, 6, 10), jacket);
      chest.position.y = 1.22;
      chest.scale.set(1.06, 1, 0.78);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, 0.1, 10), jacketDark);
      collar.position.y = 1.45;
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.1, 8), skin);
      neck.position.y = 1.5;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 14), skin);
      head.position.y = 1.64; head.scale.set(0.94, 1.05, 0.98);
      const hair = new THREE.Mesh(new THREE.SphereGeometry(0.205, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
      hair.position.y = 1.655;
      const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.03, 0.02), hairMat);
      eyeL.position.set(-0.07, 1.66, 0.185);
      const eyeR = eyeL.clone(); eyeR.position.x = 0.07;

      const mkArm = (side) => {
        const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), jacket);
        const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.22, 4, 8), jacket);
        upper.position.y = -0.15;
        const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.2, 4, 8), jacketDark);
        fore.position.y = -0.4;
        const hand = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.12, 0.07), skin);
        hand.position.y = -0.56;
        const pivot = new THREE.Group();
        pivot.position.set(side * 0.235, 1.38, 0);
        pivot.add(shoulder, upper, fore, hand);
        return { pivot, hand, upper };
      };
      const mkLeg = (side) => {
        const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.24, 4, 8), pants);
        thigh.position.y = -0.16;
        const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.24, 4, 8), pants);
        shin.position.y = -0.42;
        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.26), shoe);
        foot.position.set(0, -0.58, 0.06);
        const pivot = new THREE.Group();
        pivot.position.set(side * 0.11, 0.86, 0);
        pivot.add(thigh, shin, foot);
        return { pivot, shin, foot };
      };
      const armL = mkArm(-1), armR = mkArm(1), legL = mkLeg(-1), legR = mkLeg(1);

      // detail that reads at third-person distance: pack, zip, belt, soles, cuffs
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.3, 0.14), jacketDark);
      pack.position.set(0, 1.24, -0.2);
      const packStrap = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.02), hairMat);
      packStrap.position.set(0, 1.36, 0.165);
      const zip = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.34, 0.02), hairMat);
      zip.position.set(0, 1.2, 0.168);
      const belt = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.07, 0.26), hairMat);
      belt.position.y = 1.0;
      const soleL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.03, 0.28), NR.props.mat('cloth', { color: 0xd9dde3 }));
      soleL.position.set(0, -0.63, 0.06);
      const soleR = soleL.clone();
      legL.pivot.add(soleL); legR.pivot.add(soleR);
      const cuffL = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 8), hairMat);
      cuffL.position.y = -0.52;
      const cuffR = cuffL.clone();
      armL.pivot.add(cuffL); armR.pivot.add(cuffR);

      g.add(hips, chest, collar, neck, head, hair, eyeL, eyeR, armL.pivot, armR.pivot, legL.pivot, legR.pivot, pack, packStrap, zip, belt);
      g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
      this.model = g;
      this.limbs = {
        torso: chest, head: head, hair: hair,
        armL: armL.pivot, armR: armR.pivot,
        legL: legL.pivot, legR: legR.pivot,
        shinL: legL.shin, shinR: legR.shin,
        footL: legL.foot, footR: legR.foot
      };
      scene.add(g);
      this.group = g;
      // a small shadow blob under the player (helps on LOW where shadows are off)
      const blobGeo = new THREE.CircleGeometry(0.6, 12);
      blobGeo.rotateX(-Math.PI / 2);
      this.blob = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false }));
      this.blob.position.y = 0.02;
      scene.add(this.blob);
      return this;
    },

    teleport(x, y, z) {
      this.state.pos.set(x, y, z);
      this.state.vel.set(0, 0, 0);
      this.state.onGround = false;
      if (this.group) this.group.position.copy(this.state.pos);
    },

    eyeHeight() { return (this.state.crouching ? CROUCH_HEIGHT : HEIGHT) * this.state.scale; },
    radius() { return RADIUS * this.state.scale; },

    /* ---------------- main update ---------------- */
    update(dt, input, world, rules) {
      const s = this.state;
      const grav = rules ? rules.gravity : -22;
      const speedMul = rules ? rules.speedMul : 1;
      const jumpMul = rules ? rules.jumpMul : 1;
      const scale = s.scale;

      const axis = input.axis;
      const moving = Math.hypot(axis.x, axis.y) > 0.08;
      s.sprinting = !!input.state.run && moving && !s.crouching;
      s.crouching = !!input.state.crouch && s.onGround && s.mode !== 'swim';

      const water = world.waterAt(s.pos.x, s.pos.z);
      const inWater = s.pos.y < water - 0.2;
      if (inWater && !this._wasInWater) { if (this.events.onEnterWater) this.events.onEnterWater(); }
      this._wasInWater = inWater;
      s.mode = inWater ? 'swim' : 'walk';

      /* ---- horizontal movement ---- */
      const camYaw = NR.cam ? NR.cam.yaw : 0;
      const fwdX = -Math.sin(camYaw), fwdZ = -Math.cos(camYaw);
      const rightX = Math.cos(camYaw), rightZ = -Math.sin(camYaw);
      let wishX = fwdX * axis.y + rightX * axis.x;
      let wishZ = fwdZ * axis.y + rightZ * axis.x;
      const wishLen = Math.hypot(wishX, wishZ);
      if (wishLen > 1) { wishX /= wishLen; wishZ /= wishLen; }

      const baseSpeed = (s.crouching ? 2.1 : s.sprinting ? 8.6 : 4.4) * speedMul * (s.baseSpeed || 1);
      const accel = s.onGround ? 14 : 5;
      const targetVX = wishX * baseSpeed * (inWater ? 0.55 : 1);
      const targetVZ = wishZ * baseSpeed * (inWater ? 0.55 : 1);
      if (moving || s.onGround) {
        s.vel.x = U.damp(s.vel.x, targetVX, accel, dt);
        s.vel.z = U.damp(s.vel.z, targetVZ, accel, dt);
      } else {
        s.vel.x = U.damp(s.vel.x, 0, 6, dt);
        s.vel.z = U.damp(s.vel.z, 0, 6, dt);
      }

      /* ---- jump / swim vertical ---- */
      if (inWater) {
        s.vel.y = U.damp(s.vel.y, input.state.crouch ? -2.6 : 1.4, 4, dt);
        if (input.pressed('jump')) { s.vel.y = 4.2 * jumpMul; if (this.events.onSwim) this.events.onSwim(); }
      } else {
        if (input.pressed('jump')) {
          if (s.onGround) {
            s.vel.y = 8.2 * jumpMul * (s.baseJump || 1);
            s.jumps = 1; s.onGround = false;
            if (this.events.onJump) this.events.onJump(1);
          } else if (s.jumps < 2) {
            s.vel.y = 7.4 * jumpMul * (s.baseJump || 1);
            s.jumps = 2;
            if (this.events.onJump) this.events.onJump(2);
          }
        }
        // variable jump height: releasing early cuts the rise
        if (!input.state.jump && s.vel.y > 0) s.vel.y -= 26 * dt;
        s.vel.y += grav * dt;
        s.vel.y = U.clamp(s.vel.y, -80, 90);
      }

      /* ---- integrate + collide, axis by axis ---- */
      const wasOnGround = s.onGround;
      this._collision.x = this._collision.y = this._collision.z = false;
      this._collision.groundY = -1e9;

      this._moveAxis('x', s.vel.x * dt, dt);
      this._moveAxis('z', s.vel.z * dt, dt);
      this._moveAxis('y', s.vel.y * dt, dt);

      /* ---- terrain ground ---- */
      const groundY = world.groundAt(s.pos.x, s.pos.z);
      this._collision.groundY = Math.max(this._collision.groundY, groundY);
      if (s.pos.y < groundY) {
        s.pos.y = groundY;
        if (s.vel.y < 0) {
          if (this.events.onLand && s.vel.y < -6) this.events.onLand(-s.vel.y);
          s.vel.y = 0;
        }
        s.onGround = true;
      } else if (s.pos.y > groundY + 0.12) {
        s.onGround = false;
      }
      if (s.onGround) s.jumps = 0;

      /* ---- jump pads ---- */
      for (const pad of (world.jumpPads || [])) {
        const d = Math.hypot(pad.x - s.pos.x, pad.z - s.pos.z);
        if (d < pad.r + 1 && Math.abs(s.pos.y - pad.y) < 2.4) {
          s.vel.y = 22 * jumpMul;
          s.onGround = false;
          if (this.events.onJump) this.events.onJump(3);
        }
      }

      /* ---- carry / drop ---- */
      if (s.carrying) {
        s.carrying.mesh.position.set(
          s.pos.x + Math.sin(NR.cam.yaw) * -1.4 * scale,
          s.pos.y + 1.5 * scale,
          s.pos.z + Math.cos(NR.cam.yaw) * -1.4 * scale
        );
        if (input.pressed('drop')) {
          s.carrying.mesh.position.y = s.pos.y + 0.6;
          s.carrying = null;
        }
      }

      /* ---- respawn if we fall out of the world ---- */
      if (s.pos.y < -400) {
        const sp = NR.regions.spawn('zero-center');
        this.teleport(sp.x, sp.y, sp.z);
      }

      /* ---- apply to model ---- */
      this.group.position.copy(s.pos);
      const yawTarget = moving ? Math.atan2(wishX, wishZ) : this.group.rotation.y;
      if (moving) this.group.rotation.y = U.damp(this.group.rotation.y, yawTarget, 12, dt);
      this.group.scale.setScalar(scale);
      this.group.visible = !s.firstPerson && !NR.vehicles.driving;
      this.blob.visible = this.group.visible && s.mode !== 'swim';
      if (this.blob.visible) {
        this.blob.position.set(s.pos.x, Math.max(groundY, this._collision.groundY) + 0.03, s.pos.z);
        this.blob.scale.setScalar(scale);
        const airGap = U.clamp((s.pos.y - this.blob.position.y) / 6, 0, 1);
        this.blob.material.opacity = 0.34 * (1 - airGap * 0.7);
      }

      s.speed01 = Math.hypot(s.vel.x, s.vel.z) / 10;
      this._animate(dt, moving);
      return s;
    },

    /* move one axis and push out of any static box that we end up inside */
    _moveAxis(axis, delta, dt) {
      const s = this.state;
      if (!delta) return;
      s.pos[axis] += delta;
      const r = this.radius(), h = this.eyeHeight();
      const boxes = NR.spatial.world.query(s.pos.x, s.pos.z, r + 2.5, this._boxQuery);
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        const minX = s.pos.x - r, maxX = s.pos.x + r;
        const minZ = s.pos.z - r, maxZ = s.pos.z + r;
        const minY = s.pos.y, maxY = s.pos.y + h;
        if (maxX <= b.minX || minX >= b.maxX || maxZ <= b.minZ || minZ >= b.maxZ || maxY <= b.minY || minY >= b.maxY) continue;
        // penetration on each axis
        const px1 = maxX - b.minX, px2 = b.maxX - minX;
        const pz1 = maxZ - b.minZ, pz2 = b.maxZ - minZ;
        const py1 = maxY - b.minY, py2 = b.maxY - minY;
        if (axis === 'y') {
          if (delta < 0) {
            s.pos.y = b.maxY;
            if (this.events.onLand && s.vel.y < -6) this.events.onLand(-s.vel.y);
            s.vel.y = 0; s.onGround = true;
            this._collision.groundY = Math.max(this._collision.groundY, b.maxY);
          } else {
            s.pos.y = b.minY - h;
            s.vel.y = 0;
          }
          this._collision.y = true;
        } else {
          const pen = axis === 'x' ? Math.min(px1, px2) : Math.min(pz1, pz2);
          if (axis === 'x') s.pos.x += (px1 < px2 ? -pen : pen);
          else s.pos.z += (pz1 < pz2 ? -pen : pen);
          s.vel[axis] = 0;
          this._collision[axis] = true;
        }
      }
      // world bounds: keep the player inside the map
      const lim = 2600;
      s.pos.x = U.clamp(s.pos.x, -lim, lim);
      s.pos.z = U.clamp(s.pos.z, -lim, lim);
    },

    _animate(dt, moving) {
      const s = this.state, L = this.limbs;
      const speed = Math.hypot(s.vel.x, s.vel.z);
      const t = NR.util.now() / 1000;
      if (s.mode === 'swim') {
        L.armL.rotation.x = Math.sin(t * 6) * 1.2; L.armR.rotation.x = Math.sin(t * 6 + Math.PI) * 1.2;
        L.legL.rotation.x = Math.sin(t * 7) * 0.7; L.legR.rotation.x = Math.sin(t * 7 + Math.PI) * 0.7;
        L.torso.rotation.x = 0.9;
        this.group.position.y = s.pos.y;
        return;
      }
      if (!s.onGround) {
        L.armL.rotation.x = -0.9; L.armR.rotation.x = -0.9;
        L.legL.rotation.x = s.vel.y > 0 ? -0.5 : 0.3; L.legR.rotation.x = s.vel.y > 0 ? 0.3 : -0.3;
        L.torso.rotation.x = U.clamp(-s.vel.y * 0.02, -0.3, 0.3);
        return;
      }
      if (!moving && s.onGround) {
        // idle: breathing and a slow arm sway
        const b = Math.sin(t * 1.6) * 0.5 + 0.5;
        L.torso.position.y = 1.22 + b * 0.012;
        L.torso.rotation.x = U.damp(L.torso.rotation.x, 0.02, 6, dt);
        L.armL.rotation.x = U.damp(L.armL.rotation.x, Math.sin(t * 1.2) * 0.05, 6, dt);
        L.armR.rotation.x = U.damp(L.armR.rotation.x, -Math.sin(t * 1.2) * 0.05, 6, dt);
        L.legL.rotation.x = U.damp(L.legL.rotation.x, 0, 8, dt);
        L.legR.rotation.x = U.damp(L.legR.rotation.x, 0, 8, dt);
        if (L.shinL) { L.shinL.rotation.x = U.damp(L.shinL.rotation.x, 0, 8, dt); L.shinR.rotation.x = U.damp(L.shinR.rotation.x, 0, 8, dt); }
        return;
      }
      const stride = U.clamp(speed / 9, 0, 1);
      const phase = (this._phase = (this._phase || 0) + dt * (4 + speed * 1.7));
      const swing = Math.sin(phase) * (0.15 + stride * 0.95);
      L.legL.rotation.x = swing; L.legR.rotation.x = -swing;
      if (L.shinL) {
        L.shinL.rotation.x = Math.max(0, -swing) * 1.1;
        L.shinR.rotation.x = Math.max(0, swing) * 1.1;
      }
      L.armL.rotation.x = -swing * 0.8; L.armR.rotation.x = swing * 0.8;
      if (L.armL) { L.armL.rotation.z = 0.06; L.armR.rotation.z = -0.06; }
      L.torso.rotation.x = stride * 0.12 + (s.crouching ? 0.35 : 0);
      L.torso.position.y = 1.18 - (s.crouching ? 0.18 : 0) + Math.abs(Math.sin(phase)) * stride * 0.04;
      L.head.position.y = 1.66 - (s.crouching ? 0.22 : 0);
      // footsteps
      if (moving && speed > 1.5) {
        this._stepTimer -= dt * (speed / 4.4);
        if (this._stepTimer <= 0) {
          this._stepTimer = 0.42;
          if (this.events.onStep) this.events.onStep(stride);
        }
      }
    },

    /* pick up / drop a nearby crate */
    tryCarry() {
      if (this.state.carrying) {
        this.state.carrying = null;
        return false;
      }
      const s = this.state;
      const boxes = NR.spatial.world.query(s.pos.x, s.pos.z, 3.2, this._boxQuery);
      for (const b of boxes) {
        if (b.kind !== 'prop') continue;
        const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
        if (Math.hypot(cx - s.pos.x, cz - s.pos.z) < 2.6) {
          this.state.carrying = { mesh: { position: new THREE.Vector3(cx, b.maxY, cz) } };
          return true;
        }
      }
      return false;
    },

    save() {
      const s = this.state;
      return { x: s.pos.x, y: s.pos.y, z: s.pos.z, firstPerson: s.firstPerson, hp: s.hp };
    },
    load(data) {
      if (!data) return;
      this.teleport(data.x, data.y, data.z);
      this.state.firstPerson = !!data.firstPerson;
      if (data.hp) this.state.hp = data.hp;
    }
  };

  NR.player = P;
})();

/* ==== src/game/camera.js ==== */
/* NO RULES — game/camera.js
   Third-person orbit camera with wall collision, first-person mode, vehicle
   follow, screen shake and the smooth spring the movement code expects. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const C = {
    camera: null,
    yaw: 0, pitch: -0.18,
    distance: 6.2, targetDistance: 6.2,
    firstPerson: false,
    shake: 0, shakeDecay: 6,
    _target: new THREE.Vector3(), _desired: new THREE.Vector3(),
    _boxQuery: [], _curPos: new THREE.Vector3(),
    minPitch: -1.25, maxPitch: 1.05,

    init(camera) {
      this.camera = camera;
      return this;
    },

    update(dt, player, input) {
      const look = input.consumeLook();
      const sens = 0.0022 * (input.sensitivity || 1);
      this.yaw -= look.dx * sens;
      this.pitch -= look.dy * sens * (input.invertY ? -1 : 1);
      this.pitch = U.clamp(this.pitch, this.minPitch, this.maxPitch);

      const s = player.state;
      const driving = NR.vehicles.driving;
      const eye = player.eyeHeight();
      const scale = s.scale;

      if (driving) {
        // follow the car: position behind its heading
        const v = NR.vehicles.active;
        const carPos = v.group.position;
        this.yaw = U.damp(this.yaw, v.heading + Math.PI, 3.5, dt);
        this.pitch = U.damp(this.pitch, -0.12, 4, dt);
        this._target.set(carPos.x, carPos.y + 2.2, carPos.z);
        this.targetDistance = 8.5;
      } else if (s.firstPerson) {
        this._target.set(s.pos.x, s.pos.y + eye * 0.92, s.pos.z);
        this.targetDistance = 0.2;
      } else {
        this._target.set(s.pos.x, s.pos.y + eye * 0.62, s.pos.z);
        this.targetDistance = (s.crouching ? 3.6 : 5.4 + s.speed01 * 2.2) * scale;
      }

      // smooth distance (zoom in fast when blocked, out slowly)
      this.distance = U.damp(this.distance, this.targetDistance, 8, dt);

      const cy = Math.cos(this.pitch), sy = Math.sin(this.pitch);
      this._desired.set(
        this._target.x + Math.sin(this.yaw) * cy * this.distance,
        this._target.y - sy * this.distance + (s.firstPerson ? 0 : 0.6),
        this._target.z + Math.cos(this.yaw) * cy * this.distance
      );

      // wall collision: pull the camera in if the segment hits a building
      let dist = this.distance;
      if (dist > 0.6) {
        const boxes = NR.spatial.world.query(this._target.x, this._target.z, dist + 2, this._boxQuery);
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          for (let t = 0.15; t <= 1.0001; t += 0.12) {
            const px = U.lerp(this._target.x, this._desired.x, t);
            const py = U.lerp(this._target.y, this._desired.y, t);
            const pz = U.lerp(this._target.z, this._desired.z, t);
            if (px > b.minX && px < b.maxX && pz > b.minZ && pz < b.maxZ && py > b.minY && py < b.maxY) {
              dist = Math.max(0.5, dist * t * 0.92);
              break;
            }
          }
          if (dist < 0.6) break;
        }
      }
      const k = dist / Math.max(0.0001, this.distance);
      this._curPos.set(
        U.lerp(this._target.x, this._desired.x, k),
        U.lerp(this._target.y, this._desired.y, k),
        U.lerp(this._target.z, this._desired.z, k)
      );

      // keep the camera above the ground
      const ground = NR.world.groundAt(this._curPos.x, this._curPos.z);
      if (this._curPos.y < ground + 0.4) this._curPos.y = ground + 0.4;

      // shake
      if (this.shake > 0) {
        const s2 = this.shake * this.shake;
        this._curPos.x += (Math.random() - 0.5) * s2 * 2;
        this._curPos.y += (Math.random() - 0.5) * s2 * 2;
        this._curPos.z += (Math.random() - 0.5) * s2 * 2;
        this.shake = Math.max(0, this.shake - dt * this.shakeDecay);
      }

      this.camera.position.copy(this._curPos);
      const lookAtY = this._target.y + (s.firstPerson ? 0 : 0.2);
      this.camera.lookAt(this._target.x, lookAtY, this._target.z);

      // speed fov kick
      const targetFov = 62 + (driving ? NR.vehicles.active.speed * 0.35 : s.speed01 * 7);
      this.camera.fov = U.damp(this.camera.fov, U.clamp(targetFov, 55, 88), 4, dt);
      this.camera.updateProjectionMatrix();
      return this;
    },

    addShake(v) { this.shake = Math.min(1.2, this.shake + v); },

    toggleView(player) {
      player.state.firstPerson = !player.state.firstPerson;
      this.firstPerson = player.state.firstPerson;
      return player.state.firstPerson;
    },

    /* used by the main menu to orbit the world */
    orbit(dt, center, radius, height) {
      this._orbitAngle = (this._orbitAngle || 0) + dt * 0.06;
      const x = center.x + Math.cos(this._orbitAngle) * radius;
      const z = center.z + Math.sin(this._orbitAngle) * radius;
      this.camera.position.set(x, center.y + height, z);
      this.camera.lookAt(center.x, center.y + 8, center.z);
      this.camera.updateProjectionMatrix();
    }
  };

  NR.cam = C;
})();

/* ==== src/game/vehicles.js ==== */
/* NO RULES — game/vehicles.js
   Cars, vans and desert buggies: spawn/despawn around the player, enter/exit,
   arcade physics with gravity, collisions and world-event coupling. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const V = {
    list: [], driving: false, active: null,
    max: 8, _boxQuery: [], _tmp: new THREE.Vector3(),
    scene: null,

    init(scene) {
      this.scene = scene;
      this.list = [];
      return this;
    },

    spawnNear(x, z, type) {
      if (this.list.length >= this.max) this._recycleFar(x, z);
      const isVan = type === 'van';
      const geo = NR.props.carGeo(isVan ? 'van' : 'car');
      const colors = [0xdd3322, 0x2f6df6, 0xf0c020, 0x22b07a, 0xe8e8ee, 0x8b3bd6];
      const body = new THREE.Mesh(geo, NR.props.mat('paint', { color: colors[Math.floor(Math.random() * colors.length)] }));
      body.castShadow = NR.quality.profile().shadow.enabled;
      const g = new THREE.Group();
      g.add(body);
      const gy = NR.world.groundAt(x, z);
      g.position.set(x, gy + 0.1, z);
      this.scene.add(g);
      const v = {
        group: g, body: body, heading: Math.random() * Math.PI * 2,
        speed: 0, type: isVan ? 'van' : 'car', radius: isVan ? 1.6 : 1.4,
        length: isVan ? 4.6 : 4.2, occupied: false, spawnType: type || 'car'
      };
      this.list.push(v);
      return v;
    },

    _recycleFar(x, z) {
      let worst = null, wd = -1;
      for (const v of this.list) {
        if (v.occupied) continue;
        const d = Math.hypot(v.group.position.x - x, v.group.position.z - z);
        if (d > wd) { wd = d; worst = v; }
      }
      if (worst && wd > 120) this.remove(worst);
    },

    remove(v) {
      if (v === this.active) { this.driving = false; this.active = null; }
      if (v.group.parent) v.group.parent.remove(v.group);
      v.body.geometry.dispose();
      const i = this.list.indexOf(v);
      if (i >= 0) this.list.splice(i, 1);
    },

    nearest(pos, maxDist) {
      let best = null, bd = maxDist || 5;
      for (const v of this.list) {
        if (v.occupied) continue;
        const d = Math.hypot(v.group.position.x - pos.x, v.group.position.z - pos.z);
        if (d < bd) { bd = d; best = v; }
      }
      return best;
    },

    toggle(player, input) {
      if (this.driving) { this.exit(player); return false; }
      const v = this.nearest(player.state.pos, 6);
      if (!v) { NR.audio.play('deny'); return false; }
      this.enter(v, player);
      return true;
    },

    enter(v, player) {
      v.occupied = true;
      this.driving = true;
      this.active = v;
      player.state.pos.set(v.group.position.x, v.group.position.y + 1.2, v.group.position.z);
      NR.audio.play('enter');
      NR.audio.engine(true);
      if (NR.hud) NR.hud.toast('In the ' + (v.type === 'van' ? 'van' : 'car') + ' — W/S drive, A/D steer');
    },

    exit(player) {
      const v = this.active;
      if (!v) return;
      const side = v.heading + Math.PI / 2;
      const px = v.group.position.x + Math.sin(side) * 2.4;
      const pz = v.group.position.z + Math.cos(side) * 2.4;
      player.teleport(px, NR.world.groundAt(px, pz) + 0.4, pz);
      v.occupied = false;
      v.speed = 0;
      this.driving = false;
      this.active = null;
      NR.audio.engine(false);
    },

    update(dt, input, player, rules) {
      const timeScale = rules ? rules.timeScale : 1;
      const vdt = dt * (this.driving ? 1 : timeScale);

      /* driving */
      if (this.driving && this.active) {
        const v = this.active;
        const throttle = input.axis.y;
        const steer = input.axis.x;
        const maxSpeed = v.type === 'van' ? 26 : 42;
        v.speed += throttle * (throttle > 0 ? 16 : 26) * vdt;
        v.speed = U.clamp(v.speed, -12, maxSpeed);
        if (!throttle) v.speed = U.damp(v.speed, 0, 1.2, vdt);
        // steering scales with speed, reversed when backing up
        const turnRate = 1.5 * U.clamp(Math.abs(v.speed) / 12, 0, 1.6);
        v.heading -= steer * turnRate * vdt * (v.speed < 0 ? -1 : 1);

        const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
        const nx = v.group.position.x + fx * v.speed * vdt;
        const nz = v.group.position.z + fz * v.speed * vdt;

        // collide with buildings: stop and bounce a little
        const boxes = NR.spatial.world.query(nx, nz, v.radius + 1.4, this._boxQuery);
        let blocked = false;
        for (const b of boxes) {
          if (nx + v.radius > b.minX && nx - v.radius < b.maxX && nz + v.radius > b.minZ && nz - v.radius < b.maxZ) {
            if (b.minY > v.group.position.y + 1.6) continue;
            blocked = true; break;
          }
        }
        if (blocked) {
          v.speed = -v.speed * 0.25;
          if (Math.abs(v.speed) > 6) { NR.audio.play('hit'); NR.cam.addShake(0.25); }
        } else {
          v.group.position.x = U.clamp(nx, -2500, 2500);
          v.group.position.z = U.clamp(nz, -2500, 2500);
        }
        const gy = NR.world.groundAt(v.group.position.x, v.group.position.z);
        v.group.position.y = U.damp(v.group.position.y, gy + 0.1, 12, vdt);
        v.group.rotation.y = v.heading;
        // body roll on turns
        v.body.rotation.z = U.damp(v.body.rotation.z, -steer * U.clamp(v.speed / 30, 0, 1) * 0.12, 6, vdt);
        // keep the player glued to the car
        player.state.pos.set(v.group.position.x, v.group.position.y + 1.0, v.group.position.z);
        player.state.vel.set(0, 0, 0);
        NR.audio.engineSpeed(U.clamp(Math.abs(v.speed) / 42, 0, 1), throttle > 0);
        if (NR.hud) NR.hud.setSpeed(Math.abs(v.speed) * 3.6);
        // headlight-ish glow at night could go here; keep the draw calls low
      } else if (NR.hud) {
        NR.hud.setSpeed(null);
      }

      /* ambient traffic: simple AI cars driving along the city grid */
      for (let i = this.list.length - 1; i >= 0; i--) {
        const v = this.list[i];
        if (v.occupied) continue;
        const d = Math.hypot(v.group.position.x - player.state.pos.x, v.group.position.z - player.state.pos.z);
        if (d > NR.quality.profile().viewDist + 60) { this.remove(v); continue; }
        if (d > 140) continue; // physics LOD: far cars are not simulated
        if (v.ai) {
          v.speed = U.damp(v.speed, 9, 1, vdt);
          const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
          const nx = v.group.position.x + fx * v.speed * vdt;
          const nz = v.group.position.z + fz * v.speed * vdt;
          const boxes = NR.spatial.world.query(nx, nz, 2.4, this._boxQuery);
          let blocked = false;
          for (const b of boxes) {
            if (nx + 1.4 > b.minX && nx - 1.4 < b.maxX && nz + 1.4 > b.minZ && nz - 1.4 < b.maxZ) { blocked = true; break; }
          }
          if (blocked) {
            // turn onto the crossing road instead of grinding into the wall,
            // and keep the heading bounded
            v.heading = ((v.laneHeading || v.heading) + Math.PI / 2 * (Math.random() > 0.5 ? 1 : -1)) % (Math.PI * 2);
            v.laneHeading = v.heading;
            v.speed = 4;
          }
          else { v.group.position.x = nx; v.group.position.z = nz; }
          v.group.position.y = U.damp(v.group.position.y, NR.world.groundAt(v.group.position.x, v.group.position.z) + 0.1, 10, vdt);
          v.group.rotation.y = v.heading;
        }
      }
    },

    /* spawn ambient traffic around the player, on the road lanes */
    maintain(player, profile) {
      const city = NR.regions.regionAt(player.state.pos.x, player.state.pos.z);
      const urban = city.id === 'zero-center' || city.id === 'fun-island' || city.id === 'under-zero';
      const want = urban ? Math.max(8, Math.round(profile.npcMax * 0.9)) : 2;
      let ambient = 0;
      for (const v of this.list) if (v.ai) ambient++;
      if (ambient >= want) return;
      const px = player.state.pos.x, pz = player.state.pos.z;
      const step = city.id === 'zero-center' ? 40 : 56;
      for (let k = 0; k < 3 && ambient + k < want; k++) {
        // pick a grid line near the player and put the car in a lane on it,
        // pointing along the road instead of drifting at a random angle
        const alongZ = Math.random() > 0.5;
        const lane = Math.random() > 0.5 ? 1 : -1;
        const ahead = (60 + Math.random() * 150) * (Math.random() > 0.5 ? 1 : -1);
        let x, z, heading;
        if (alongZ) {
          const line = Math.round((px + (Math.random() - 0.5) * step * 2) / step) * step;
          x = line + lane * 1.9; z = pz + ahead; heading = lane > 0 ? 0 : Math.PI;
        } else {
          const line = Math.round((pz + (Math.random() - 0.5) * step * 2) / step) * step;
          x = px + ahead; z = line + lane * 1.9; heading = lane > 0 ? Math.PI / 2 : -Math.PI / 2;
        }
        if (NR.regions.regionAt(x, z).id !== city.id) continue;
        const v = this.spawnNear(x, z, Math.random() > 0.8 ? 'van' : 'car');
        v.ai = true;
        v.heading = heading;
        v.laneHeading = heading;
      }
    },

    save() {
      return this.list.filter(v => !v.ai).map(v => ({ x: v.group.position.x, y: v.group.position.y, z: v.group.position.z, h: v.heading, type: v.type }));
    },
    load(data) {
      if (!data) return;
      for (const v of this.list.slice()) this.remove(v);
      for (const d of data) {
        const v = this.spawnNear(d.x, d.z, d.type);
        v.heading = d.h;
        v.group.position.y = d.y;
      }
    }
  };

  NR.vehicles = V;
})();

/* ==== src/game/norules.js ==== */
/* NO RULES — game/norules.js
   The NO RULES world-event system: ten events, each with a real physical
   effect, a duration, visuals and conflict rules. Everything else in the game
   reads gravity / speedMul / jumpMul / timeScale from here. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const BASE_GRAVITY = -22;

  const EVENTS = {
    'ZERO GRAVITY': {
      id: 'zero-gravity', duration: 22, conflicts: ['REVERSE GRAVITY', 'SKY WORLD'],
      apply() { this.gravity = 0.0; this.jumpMul = 1.4; }, sub: 'gravity switched off'
    },
    'REVERSE GRAVITY': {
      id: 'reverse-gravity', duration: 18, conflicts: ['ZERO GRAVITY'],
      apply() { this.gravity = 20; this.jumpMul = 0.7; }, sub: 'everything falls up'
    },
    'GIANT MODE': {
      id: 'giant', duration: 20, conflicts: ['MINI WORLD'],
      apply() { this.scaleTarget = 3.0; this.speedMul = 1.45; this.jumpMul = 1.2; }, sub: 'you are 3x taller'
    },
    'MINI WORLD': {
      id: 'mini', duration: 20, conflicts: ['GIANT MODE'],
      apply() { this.scaleTarget = 0.35; this.speedMul = 1.2; this.jumpMul = 0.85; }, sub: 'the world is huge'
    },
    'TIME FREEZE': {
      id: 'time-freeze', duration: 14, conflicts: ['SPEED WORLD'],
      apply() { this.timeScale = 0.02; }, sub: 'the world stops moving'
    },
    'SUPER JUMP': {
      id: 'super-jump', duration: 24, conflicts: [],
      apply() { this.jumpMul = 3.2; }, sub: 'jump 3x higher'
    },
    'FLOOD CITY': {
      id: 'flood', duration: 34, conflicts: ['SKY WORLD'],
      apply() { this.floodTarget = 9.5; }, sub: 'the water is rising'
    },
    'SKY WORLD': {
      id: 'sky-world', duration: 26, conflicts: ['ZERO GRAVITY', 'FLOOD CITY'],
      apply() { this.gravity = -6.5; this.jumpMul = 2.0; }, sub: 'low gravity, high sky'
    },
    'CHAOS MODE': {
      id: 'chaos', duration: 24, conflicts: [],
      apply() { this.chaos = true; }, sub: 'the rules are random now'
    },
    'SPEED WORLD': {
      id: 'speed-world', duration: 20, conflicts: ['TIME FREEZE'],
      apply() { this.timeScale = 1.9; this.speedMul = 1.75; }, sub: 'everything is faster'
    }
  };

  const N = {
    defs: EVENTS,
    names: Object.keys(EVENTS),
    active: [],               // [{name, def, remaining, total}]
    queue: [],
    gravity: BASE_GRAVITY, speedMul: 1, jumpMul: 1, timeScale: 1, scaleTarget: 1,
    floodLevel: -1e8, floodTarget: -1e8, chaos: false,
    autoTimer: 75, autoEnabled: true,
    onChange: null, onMessage: null,

    reset() {
      this.active = []; this.queue = [];
      this.gravity = BASE_GRAVITY; this.speedMul = 1; this.jumpMul = 1; this.timeScale = 1;
      this.scaleTarget = 1; this.floodLevel = -1e8; this.floodTarget = -1e8; this.chaos = false;
      this.autoTimer = 75;
      if (NR.world) { NR.world.floodWater.visible = false; NR.world.floodWater.position.y = -200; }
      if (NR.player) NR.player.state.scale = 1;
    },

    isActive(name) { return this.active.some(e => e.name === name); },

    /* start an event by display name; returns false if it conflicts */
    start(name, silent) {
      const def = EVENTS[name];
      if (!def) return false;
      if (this.isActive(name)) return false;
      for (const c of def.conflicts) {
        if (this.isActive(c)) {
          // incompatible: queue it instead of breaking the active one
          if (!this.queue.includes(name)) this.queue.push(name);
          return false;
        }
      }
      const entry = { name: name, def: def, remaining: def.duration, total: def.duration };
      this.active.push(entry);
      this._recompute();
      if (!silent) {
        NR.audio.play('event');
        if (this.onMessage) this.onMessage(name, def.sub, 'start');
        if (NR.hud) NR.hud.showEvent(name, def.sub);
      }
      return true;
    },

    stop(name, silent) {
      const i = this.active.findIndex(e => e.name === name);
      if (i < 0) return false;
      this.active.splice(i, 1);
      this._recompute();
      if (!silent && this.onMessage) this.onMessage(name, '', 'end');
      return true;
    },

    /* recompute all derived modifiers from the active set */
    _recompute() {
      this.gravity = BASE_GRAVITY;
      this.speedMul = 1; this.jumpMul = 1; this.timeScale = 1; this.scaleTarget = 1;
      this.floodTarget = -1e8; this.chaos = false;
      for (const e of this.active) {
        const ctx = this;
        // each apply() writes into `this`, so bind it to the system
        e.def.apply.call(ctx);
      }
      if (NR.player) NR.player.state.scale = U.damp(NR.player.state.scale, this.scaleTarget, 6, 1 / 60);
    },

    /* pick a random event that does not conflict with what is running */
    triggerRandom() {
      const candidates = this.names.filter(n => {
        if (this.isActive(n)) return false;
        const def = EVENTS[n];
        return !def.conflicts.some(c => this.isActive(c));
      });
      if (!candidates.length) return null;
      const name = candidates[Math.floor(Math.random() * candidates.length)];
      this.start(name);
      return name;
    },

    update(dt, player) {
      /* durations */
      for (let i = this.active.length - 1; i >= 0; i--) {
        const e = this.active[i];
        e.remaining -= dt;
        if (e.remaining <= 0) {
          this.active.splice(i, 1);
          if (this.onMessage) this.onMessage(e.name, '', 'end');
          if (NR.hud) NR.hud.hideEvent(e.name);
        }
      }
      if (this.active.length !== this._lastCount) {
        this._lastCount = this.active.length;
        this._recompute();
      }

      /* queued events start when the conflict clears */
      if (this.queue.length) {
        const next = this.queue[0];
        if (!EVENTS[next].conflicts.some(c => this.isActive(c)) && !this.isActive(next)) {
          this.queue.shift();
          this.start(next);
        }
      }

      /* random world events */
      if (this.autoEnabled) {
        this.autoTimer -= dt;
        if (this.autoTimer <= 0) {
          this.autoTimer = 65 + Math.random() * 80;
          if (!this.active.length) this.triggerRandom();
        }
      }

      /* flood water rises and falls */
      if (this.floodTarget > -1e7) {
        this.floodLevel = U.damp(this.floodLevel < -1e7 ? -4 : this.floodLevel, this.floodTarget, 0.7, dt);
        const fw = NR.world.floodWater;
        fw.visible = this.floodLevel > -1e7;
        fw.position.set(player ? player.state.pos.x : 0, this.floodLevel, player ? player.state.pos.z : 0);
      } else if (this.floodLevel > -1e7) {
        this.floodLevel = U.damp(this.floodLevel, -20, 0.35, dt);
        const fw = NR.world.floodWater;
        fw.position.y = this.floodLevel;
        if (this.floodLevel < -15) { this.floodLevel = -1e8; fw.visible = false; }
      }

      /* chaos: random impulses and shake */
      if (this.chaos && player) {
        this._chaosTimer = (this._chaosTimer || 0) - dt;
        if (this._chaosTimer <= 0) {
          this._chaosTimer = 0.8 + Math.random() * 1.6;
          player.state.vel.x += (Math.random() - 0.5) * 26;
          player.state.vel.z += (Math.random() - 0.5) * 26;
          player.state.vel.y += Math.random() * 12;
          this.gravity = -8 - Math.random() * 26;
          if (NR.cam) NR.cam.addShake(0.4);
          NR.audio.play('hit');
        }
      }

      /* player scale easing (giant / mini) */
      if (player) {
        const s = player.state.scale;
        if (Math.abs(s - this.scaleTarget) > 0.01) {
          player.state.scale = U.damp(s, this.scaleTarget, 5, dt);
          if (NR.cam) NR.cam.distance = Math.max(NR.cam.distance, player.state.scale * 4);
        }
      }
    },

    status() {
      return {
        gravity: Math.round(this.gravity * 10) / 10,
        speedMul: this.speedMul, jumpMul: this.jumpMul, timeScale: this.timeScale,
        scale: Math.round(this.scaleTarget * 100) / 100,
        flood: this.floodLevel > -1e7 ? Math.round(this.floodLevel * 10) / 10 : null,
        active: this.active.map(e => ({ name: e.name, remaining: Math.round(e.remaining * 10) / 10 })),
        queued: this.queue.slice()
      };
    }
  };

  NR.norules = N;
})();
