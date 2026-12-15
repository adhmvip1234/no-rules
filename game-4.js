
/* ==== src/game/npc.js ==== */
/* NO RULES — game/npc.js
   Pedestrians with distance-based LOD: full update near the player, staggered
   updates in the middle distance, frozen far away, despawned beyond view. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const N = {
    list: [], scene: null, max: 24, _boxQuery: [], _tick: 0,
    init(scene) { this.scene = scene; this.list = []; return this; },

    _makePed(x, z) {
      const geo = NR.props.pedGeo();
      const mesh = new THREE.Mesh(geo, NR.props.mat('cloth', { color: [0x3355aa, 0xaa3355, 0x33aa77, 0xcccccc, 0x8844cc][Math.floor(Math.random() * 5)] }));
      mesh.castShadow = NR.quality.profile().shadow.enabled;
      const g = new THREE.Group();
      g.add(mesh);
      g.position.set(x, NR.world.groundAt(x, z), z);
      this.scene.add(g);
      return { group: g, mesh: mesh, heading: Math.random() * Math.PI * 2, speed: 0.9 + Math.random() * 1.1, timer: 2 + Math.random() * 4, phase: Math.random() * 6, lod: 0 };
    },

    maintain(player, profile) {
      const max = profile.npcMax;
      const px = player.state.pos.x, pz = player.state.pos.z;
      // despawn far / over budget
      for (let i = this.list.length - 1; i >= 0; i--) {
        const p = this.list[i];
        const d = Math.hypot(p.group.position.x - px, p.group.position.z - pz);
        if (d > Math.min(profile.viewDist * 0.55, 200) || this.list.length > max) {
          this.scene.remove(p.group);
          p.mesh.geometry.dispose();
          this.list.splice(i, 1);
        }
      }
      // spawn in the city streets / island / market
      const region = NR.regions.regionAt(px, pz);
      const density = region.props.peds;
      const want = Math.round(max * density);
      if (this.list.length >= want) return;
      for (let i = 0; i < 2 && this.list.length < want; i++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 18 + Math.random() * 60;
        const x = px + Math.cos(ang) * dist, z = pz + Math.sin(ang) * dist;
        if (NR.regions.regionAt(x, z).id !== region.id) continue;
        this.list.push(this._makePed(x, z));
      }
    },

    update(dt, player, timeScale) {
      this._tick++;
      const px = player.state.pos.x, pz = player.state.pos.z;
      for (const p of this.list) {
        const d = Math.hypot(p.group.position.x - px, p.group.position.z - pz);
        // animation / AI LOD
        if (d < 55) p.lod = 0; else if (d < 130) p.lod = 1; else p.lod = 2;
        if (p.lod === 2) continue;                       // frozen
        if (p.lod === 1 && this._tick % 4 !== 0) continue; // 1/4 rate
        const step = dt * timeScale * (p.lod === 1 ? 4 : 1);

        p.timer -= step;
        if (p.timer <= 0) { p.timer = 2 + Math.random() * 5; p.heading += (Math.random() - 0.5) * 1.8; }
        const nx = p.group.position.x + Math.sin(p.heading) * p.speed * step;
        const nz = p.group.position.z + Math.cos(p.heading) * p.speed * step;
        const boxes = NR.spatial.world.query(nx, nz, 1.6, this._boxQuery);
        let blocked = false;
        for (const b of boxes) {
          if (nx > b.minX - 0.4 && nx < b.maxX + 0.4 && nz > b.minZ - 0.4 && nz < b.maxZ + 0.4 && b.minY < p.group.position.y + 1.7) { blocked = true; break; }
        }
        if (blocked) p.heading += 2.1 + Math.random();
        else { p.group.position.x = nx; p.group.position.z = nz; }
        p.group.position.y = NR.world.groundAt(p.group.position.x, p.group.position.z);
        p.group.rotation.y = p.heading;
        // walk bob
        p.phase += step * 6;
        p.mesh.position.y = Math.abs(Math.sin(p.phase)) * 0.06;
        p.mesh.rotation.z = Math.sin(p.phase) * 0.05;
      }
    },

    count() { return this.list.length; },
    clear() {
      for (const p of this.list) { this.scene.remove(p.group); p.mesh.geometry.dispose(); }
      this.list.length = 0;
    }
  };

  NR.npc = N;
})();

/* ==== src/game/missions.js ==== */
/* NO RULES — game/missions.js
   Missions, collectibles, coins, XP/levels and the shop with unlockables. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const MISSIONS = [
    {
      id: 'street-run', region: 'zero-center', title: 'STREET RUN', type: 'collect', count: 5,
      obj: 'Collect 5 coins in ZERO CENTER', reward: 120, xp: 60
    },
    {
      id: 'temple-hunt', region: 'lost-dunes', title: 'TEMPLE HUNT', type: 'reach', count: 1,
      obj: 'Reach the marked temple in LOST DUNES', reward: 200, xp: 90
    },
    {
      id: 'island-hop', region: 'skyland', title: 'ISLAND HOPPER', type: 'reach', count: 1,
      obj: 'Reach the marked sky island', reward: 220, xp: 100
    },
    {
      id: 'power-cell', region: 'under-zero', title: 'POWER CELL', type: 'collect', count: 3,
      obj: 'Collect 3 power cells in UNDER ZERO', reward: 260, xp: 120
    },
    {
      id: 'big-wheel', region: 'fun-island', title: 'BIG WHEEL', type: 'reach', count: 1,
      obj: 'Reach the big wheel on FUN ISLAND', reward: 180, xp: 80
    }
  ];

  const SHOP = [
    { id: 'paint-blue', name: 'Blue paint', cost: 150, kind: 'outfit', desc: 'Blue racing jacket' },
    { id: 'paint-red', name: 'Red paint', cost: 150, kind: 'outfit', desc: 'Red racing jacket' },
    { id: 'car-van', name: 'Cargo van', cost: 400, kind: 'vehicle', desc: 'Spawns a van next to you' },
    { id: 'ability-glide', name: 'Long jump', cost: 600, kind: 'ability', desc: 'Extra jump height' },
    { id: 'ability-speed', name: 'Sprint boost', cost: 800, kind: 'ability', desc: 'Faster sprint' }
  ];

  const M = {
    defs: MISSIONS, shop: SHOP,
    coins: 0, xp: 0, level: 1, unlocked: [], completed: [],
    current: null, target: null, collected: 0,
    collectibles: [], scene: null, _pickups: [],

    init(scene) {
      this.scene = scene;
      this.collectibles = [];
      return this;
    },

    reset() {
      this.coins = 0; this.xp = 0; this.level = 1; this.unlocked = []; this.completed = [];
      this.current = null; this.target = null; this.collected = 0;
      this.clearCollectibles();
    },

    missionFor(regionId) {
      return this.defs.find(m => m.region === regionId) || null;
    },

    startMission(id, player) {
      const def = this.defs.find(m => m.id === id);
      if (!def || this.completed.includes(id)) return false;
      this.current = def;
      this.collected = 0;
      if (def.type === 'collect') this.spawnCollectibles(def, player);
      else this.setTargetFor(def, player);
      if (NR.hud) NR.hud.toast('Mission: ' + def.title + ' — ' + def.obj);
      return true;
    },

    setTargetFor(def, player) {
      // a landmark in the mission's region: pick a spot a few hundred metres away
      const region = NR.regions.byId[def.region];
      const ang = Math.random() * Math.PI * 2;
      const rad = region.radius * 0.55;
      const x = region.cx + Math.cos(ang) * rad, z = region.cz + Math.sin(ang) * rad;
      this.target = { x: x, z: z, y: NR.regions.heightAt(x, z), region: def.region };
    },

    spawnCollectibles(def, player) {
      this.clearCollectibles();
      const region = NR.regions.byId[def.region];
      const geo = new THREE.TorusGeometry(0.45, 0.16, 8, 14);
      for (let i = 0; i < def.count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const rad = 20 + Math.random() * region.radius * 0.5;
        const x = region.cx + Math.cos(ang) * rad, z = region.cz + Math.sin(ang) * rad;
        const y = NR.regions.heightAt(x, z) + 1.4;
        const mesh = new THREE.Mesh(geo, NR.props.mat('gold'));
        mesh.position.set(x, y, z);
        this.scene.add(mesh);
        this.collectibles.push({ mesh: mesh, x: x, y: y, z: z, taken: false });
      }
    },

    clearCollectibles() {
      for (const c of this.collectibles) this.scene.remove(c.mesh);
      this.collectibles.length = 0;
    },

    update(dt, player, regionId) {
      /* auto-start the mission for the region the player is in */
      if (!this.current) {
        const def = this.missionFor(regionId);
        if (def && !this.completed.includes(def.id)) this.startMission(def.id, player);
      } else if (this.current.region !== regionId) {
        // different region: leave the old mission available again
        this.current = null;
        this.clearCollectibles();
        this.target = null;
        const def = this.missionFor(regionId);
        if (def && !this.completed.includes(def.id)) this.startMission(def.id, player);
      }

      /* collectible pickup + spin */
      for (const c of this.collectibles) {
        if (c.taken) continue;
        c.mesh.rotation.y += dt * 2.2;
        c.mesh.position.y = c.y + Math.sin(NR.util.now() / 500) * 0.18;
        const d = Math.hypot(c.x - player.state.pos.x, c.z - player.state.pos.z);
        if (d < 2.2 && Math.abs(c.y - player.state.pos.y) < 3.5) {
          c.taken = true;
          this.scene.remove(c.mesh);
          this.addCoins(10);
          this.collected++;
          NR.audio.play('coin');
          if (this.current && this.collected >= this.current.count) this.complete();
        }
      }

      /* reach target */
      if (this.target && this.current && this.current.type === 'reach') {
        const d = Math.hypot(this.target.x - player.state.pos.x, this.target.z - player.state.pos.z);
        if (d < 8) this.complete();
      }
    },

    complete() {
      if (!this.current) return;
      const def = this.current;
      this.completed.push(def.id);
      this.addCoins(def.reward);
      this.addXp(def.xp);
      if (NR.hud) NR.hud.toast('Mission complete: ' + def.title + '  +' + def.reward + ' ¢');
      NR.audio.play('unlock');
      this.current = null;
      this.clearCollectibles();
      this.target = null;
    },

    addCoins(n) { this.coins += n; if (NR.hud) NR.hud.setCoins(this.coins); },
    addXp(n) {
      this.xp += n;
      const need = this.level * 100;
      if (this.xp >= need) { this.xp -= need; this.level++; NR.audio.play('unlock'); if (NR.hud) NR.hud.toast('Level ' + this.level + '!'); }
      if (NR.hud) NR.hud.setLevel(this.level, this.xp);
    },

    buy(id, player) {
      const item = this.shop.find(s => s.id === id);
      if (!item) return false;
      if (this.unlocked.includes(id)) return false;
      if (this.coins < item.cost) { NR.audio.play('deny'); return false; }
      this.coins -= item.cost;
      this.unlocked.push(id);
      NR.audio.play('buy');
      if (item.kind === 'vehicle' && player) {
        const v = NR.vehicles.spawnNear(player.state.pos.x + 4, player.state.pos.z + 4, 'van');
        if (v) v.heading = 0;
      }
      if (item.kind === 'ability' && player) {
        if (id === 'ability-glide') NR.player.state.baseJump = 1.35;
        if (id === 'ability-speed') NR.player.state.baseSpeed = 1.25;
      }
      if (NR.hud) { NR.hud.setCoins(this.coins); NR.hud.toast('Bought: ' + item.name); }
      return true;
    },

    objectiveText() {
      if (!this.current) return 'free roam · explore NEW ZERO';
      if (this.current.type === 'collect') return this.current.obj + '  (' + this.collected + '/' + this.current.count + ')';
      return this.current.obj;
    },

    save() {
      return {
        coins: this.coins, xp: this.xp, level: this.level, unlocked: this.unlocked,
        completed: this.completed, current: this.current ? this.current.id : null, collected: this.collected
      };
    },
    load(data, player) {
      if (!data) return;
      this.coins = data.coins || 0; this.xp = data.xp || 0; this.level = data.level || 1;
      this.unlocked = data.unlocked || []; this.completed = data.completed || [];
      this.current = null; this.collected = 0;
      if (data.current && !this.completed.includes(data.current)) this.startMission(data.current, player);
      if (NR.hud) { NR.hud.setCoins(this.coins); NR.hud.setLevel(this.level, this.xp); }
    }
  };

  NR.missions = M;
})();

/* ==== src/ui/hud.js ==== */
/* NO RULES — ui/hud.js
   In-game HUD: minimap, coins/level, region, mission, event banner, interaction
   prompt, vehicle speed, toasts and the debug overlay. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const H = {
    el: {}, map: null, ctx: null, debug: false, _toastTimer: 0, _eventName: '',
    _mapTimer: 0, _boxQuery: [],

    init() {
      const g = (id) => document.getElementById(id);
      this.el = {
        hud: g('hud'), map: g('minimap'), coins: g('coins'), level: g('level'), xp: g('xp'),
        region: g('regionTag'), missionTitle: g('missionTitle'), missionObj: g('missionObj'),
        banner: g('eventBanner'), bannerBig: g('eventBanner') ? g('eventBanner').querySelector('.big') : null,
        bannerSub: g('eventBanner') ? g('eventBanner').querySelector('.sub') : null,
        chip: g('eventChip'), prompt: g('prompt'), speedo: g('speedo'), toast: g('toast'),
        debug: g('debug'), fpsMini: g('fpsMini'), qMini: g('qMini')
      };
      this.map = this.el.map;
      if (this.map) this.ctx = this.map.getContext('2d');
      return this;
    },

    show() { if (this.el.hud) this.el.hud.classList.remove('hidden'); },
    hide() { if (this.el.hud) this.el.hud.classList.add('hidden'); },

    setCoins(n) { if (this.el.coins) this.el.coins.textContent = n; },
    setLevel(l, xp) {
      if (this.el.level) this.el.level.textContent = l;
      if (this.el.xp) this.el.xp.textContent = xp;
    },
    setRegion(name) { if (this.el.region) this.el.region.textContent = name; },

    setMission(title, obj) {
      if (this.el.missionTitle) this.el.missionTitle.textContent = title;
      if (this.el.missionObj) this.el.missionObj.textContent = obj;
    },

    showEvent(name, sub) {
      this._eventName = name;
      if (this.el.bannerBig) this.el.bannerBig.textContent = name;
      if (this.el.bannerSub) this.el.bannerSub.textContent = sub || 'NO RULES EVENT';
      if (this.el.banner) { this.el.banner.classList.add('show'); }
      if (this.el.chip) { this.el.chip.textContent = name; this.el.chip.classList.add('show'); }
      clearTimeout(this._bannerTimer);
      this._bannerTimer = setTimeout(() => { if (this.el.banner) this.el.banner.classList.remove('show'); }, 2600);
    },
    hideEvent(name) {
      if (this._eventName !== name) return;
      if (this.el.chip) this.el.chip.classList.remove('show');
    },

    toast(msg) {
      if (!this.el.toast) return;
      this.el.toast.textContent = msg;
      this.el.toast.classList.add('show');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => this.el.toast.classList.remove('show'), 2800);
    },

    setPrompt(text) {
      if (!this.el.prompt) return;
      if (!text) { this.el.prompt.classList.remove('show'); return; }
      this.el.prompt.textContent = text;
      this.el.prompt.classList.add('show');
    },

    setSpeed(kmh) {
      if (!this.el.speedo) return;
      if (kmh === null || kmh === undefined) { this.el.speedo.classList.remove('show'); return; }
      this.el.speedo.classList.add('show');
      this.el.speedo.querySelector('.n').textContent = Math.round(kmh);
    },

    toggleDebug(force) {
      this.debug = force === undefined ? !this.debug : !!force;
      if (this.el.debug) this.el.debug.classList.toggle('show', this.debug);
      if (NR.save) { NR.save.settings.debug = this.debug; NR.save.saveSettings(); }
    },

    update(dt, ctx) {
      const { player, region, missions, rules } = ctx;
      // mini perf readout
      if (this.el.fpsMini) this.el.fpsMini.textContent = Math.round(NR.perf.fps);
      if (this.el.qMini) {
        const q = NR.quality.info();
        this.el.qMini.textContent = q.active + (q.renderScale < 0.99 ? ' ' + Math.round(q.renderScale * 100) + '%' : '');
      }
      // region + mission
      if (region) this.setRegion(region.name);
      if (missions) this.setMission(missions.current ? missions.current.title : 'FREE ROAM', missions.objectiveText());

      // interaction prompt
      let prompt = '';
      if (!NR.vehicles.driving) {
        const v = NR.vehicles.nearest(player.state.pos, 6);
        if (v) prompt = 'E / USE — enter ' + (v.type === 'van' ? 'van' : 'car');
        else if (player.state.carrying) prompt = 'Q — drop the crate';
      } else prompt = 'F / CAR — get out';
      this.setPrompt(prompt);

      // debug overlay
      if (this.debug && this.el.debug) {
        const s = NR.perf.snapshot();
        const ws = NR.world.stats;
        const q = NR.quality.info();
        const rs = rules ? rules.status() : { active: [] };
        const ev = rs.active.length ? rs.active.map(e => e.name + ' ' + e.remaining + 's').join(', ') : 'none';
        this.el.debug.textContent =
          'FPS ' + s.fps.toFixed(1) + '  frame ' + s.frameMs.toFixed(2) + 'ms  cpu ' + s.cpuMs.toFixed(2) + 'ms\n' +
          'draws ' + s.calls + '  tris ' + (s.tris / 1000).toFixed(0) + 'k  tex ' + s.textures + '  geo ' + s.geometries + '\n' +
          'visible ' + s.visible + '  chunks ' + s.chunks + '/' + ws.queued + 'q  occluded ' + ws.occluded + '\n' +
          'quality ' + q.active + ' (' + q.level + ')  res ' + q.renderScale + '  dpr ' + s.dpr + '\n' +
          'region ' + (region ? region.name : '-') + '  pos ' + player.state.pos.x.toFixed(0) + ',' + player.state.pos.y.toFixed(0) + ',' + player.state.pos.z.toFixed(0) + '\n' +
          'gravity ' + rs.gravity + '  time x' + rs.timeScale + '  scale ' + rs.scale + '\n' +
          'events ' + ev;
      }

      // minimap at ~8 Hz
      this._mapTimer -= dt;
      if (this._mapTimer <= 0) { this._mapTimer = 0.12; this._drawMinimap(ctx); }
    },

    _drawMinimap(ctx) {
      const c = this.ctx, el = this.map;
      if (!c || !el) return;
      const { player, region, missions } = ctx;
      const W = el.width, Hh = el.height;
      const scale = 0.45;                 // pixels per metre
      const px = player.state.pos.x, pz = player.state.pos.z;
      c.clearRect(0, 0, W, Hh);
      // background tint by region
      const tint = region && region.palette ? region.palette.accent : 0x37f2d0;
      const col = '#' + tint.toString(16).padStart(6, '0');
      c.fillStyle = 'rgba(4,10,16,.85)';
      c.fillRect(0, 0, W, Hh);

      // buildings near the player
      const boxes = NR.spatial.world.query(px, pz, W / scale * 0.75, this._boxQuery);
      c.fillStyle = 'rgba(120,150,175,.5)';
      let drawn = 0;
      for (const b of boxes) {
        if (b.kind !== 'building' && b.kind !== 'walls') continue;
        if (drawn++ > 120) break;
        const x = (b.minX - px) * scale + W / 2;
        const y = (b.minZ - pz) * scale + Hh / 2;
        const w = Math.max(1, (b.maxX - b.minX) * scale);
        const h = Math.max(1, (b.maxZ - b.minZ) * scale);
        if (x < -20 || y < -20 || x > W + 20 || y > Hh + 20) continue;
        c.fillRect(x, y, w, h);
      }
      // coins
      if (missions && missions.collectibles) {
        c.fillStyle = '#ffd24a';
        for (const cc of missions.collectibles) {
          if (cc.taken) continue;
          const x = (cc.x - px) * scale + W / 2, y = (cc.z - pz) * scale + Hh / 2;
          c.beginPath(); c.arc(x, y, 2.2, 0, 6.3); c.fill();
        }
      }
      // mission target
      if (missions && missions.target) {
        const x = (missions.target.x - px) * scale + W / 2, y = (missions.target.z - pz) * scale + Hh / 2;
        const cx = U.clamp(x, 6, W - 6), cy = U.clamp(y, 6, Hh - 6);
        c.strokeStyle = '#ff3d81'; c.lineWidth = 2;
        c.beginPath(); c.arc(cx, cy, 4, 0, 6.3); c.stroke();
        if (cx !== x || cy !== y) { c.beginPath(); c.moveTo(cx, cy); c.lineTo(x, y); c.stroke(); }
      }
      // player arrow
      c.save();
      c.translate(W / 2, Hh / 2);
      c.rotate(-NR.cam.yaw);
      c.fillStyle = col;
      c.beginPath(); c.moveTo(0, -6); c.lineTo(4.5, 5); c.lineTo(0, 2.5); c.lineTo(-4.5, 5); c.closePath(); c.fill();
      c.restore();
      // frame
      c.strokeStyle = 'rgba(55,242,208,.35)'; c.lineWidth = 1;
      c.strokeRect(0.5, 0.5, W - 1, Hh - 1);
      // north marker
      c.fillStyle = 'rgba(230,245,255,.6)'; c.font = '9px sans-serif';
      c.fillText('N', W - 12, 12);
    }
  };

  NR.hud = H;
})();

/* ==== src/ui/ui.js ==== */
/* NO RULES — ui/ui.js
   Main menu, settings sheet (bound to the quality system), controls, about and
   the pause menu. No dead buttons: every control is wired to a real system. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const UI = {
    el: {},
    init() {
      const g = (id) => document.getElementById(id);
      this.el = {
        boot: g('boot'), barFill: g('barFill'), bootMsg: g('bootMsg'),
        menu: g('menu'), hud: g('hud'),
        btnPlay: g('btnPlay'), btnContinue: g('btnContinue'), btnSettings: g('btnSettings'),
        btnControls: g('btnControls'), btnAbout: g('btnAbout'),
        sheetSettings: g('sheetSettings'), sheetControls: g('sheetControls'),
        sheetAbout: g('sheetAbout'), sheetPause: g('sheetPause'),
        buildId: g('buildId')
      };
      this._bind();
      this.syncSettings();
      return this;
    },

    _bind() {
      const e = this.el;
      const on = (el, fn) => { if (el) el.addEventListener('click', fn); };
      on(e.btnPlay, () => { NR.audio.init(); NR.audio.resume(); NR.game.newGame(); });
      on(e.btnContinue, () => { NR.audio.init(); NR.audio.resume(); NR.game.continueGame(); });
      on(e.btnSettings, () => this.open('settings'));
      on(e.btnControls, () => this.open('controls'));
      on(e.btnAbout, () => this.open('about'));
      on(document.getElementById('setClose'), () => this.closeAll());
      on(document.getElementById('ctrlClose'), () => this.closeAll());
      on(document.getElementById('aboutClose'), () => this.closeAll());
      on(document.getElementById('pResume'), () => NR.game.resume());
      on(document.getElementById('pSave'), () => { NR.game.saveGame(); this.closeAll(); NR.game.resume(); });
      on(document.getElementById('pSettings'), () => { this.el.sheetPause.classList.add('hidden'); this.open('settings'); this._fromPause = true; });
      on(document.getElementById('pQuit'), () => { this.closeAll(); NR.game.quitToMenu(); });

      /* quality profile */
      document.querySelectorAll('#segQuality button').forEach(btn => {
        btn.addEventListener('click', () => {
          const q = btn.getAttribute('data-q');
          NR.save.settings.quality = q;
          NR.save.saveSettings();
          NR.quality.setLevel(q);
          this.syncSettings();
          NR.audio.play('ui');
        });
      });

      /* sliders: shadow, tex, view, density, fx, light, res, fps */
      const bindRange = (id, labelId, fn, fmt) => {
        const el = document.getElementById(id);
        const lab = document.getElementById(labelId);
        if (!el) return;
        const update = () => {
          const v = Number(el.value);
          if (lab) lab.textContent = fmt ? fmt(v) : v;
          fn(v);
        };
        el.addEventListener('input', update);
        this['_r_' + id] = update;
      };
      bindRange('sShadow', 'vShadow', (v) => { NR.save.settings.shadow = v; NR.save.saveSettings(); NR.quality.setOverride('shadow', v); }, (v) => ['OFF', 'LOW', 'HIGH', 'ULTRA'][v]);
      bindRange('sTex', 'vTex', (v) => { NR.save.settings.tex = v; NR.save.saveSettings(); NR.quality.setOverride('tex', v); }, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      bindRange('sView', 'vView', (v) => { NR.save.settings.view = v; NR.save.saveSettings(); NR.quality.setOverride('view', v); }, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      bindRange('sDensity', 'vDensity', (v) => { NR.save.settings.density = v; NR.save.saveSettings(); NR.quality.setOverride('density', v); }, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      bindRange('sFx', 'vFx', (v) => { NR.save.settings.fx = v; NR.save.saveSettings(); NR.quality.setOverride('fx', v); }, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      bindRange('sLight', 'vLight', (v) => { NR.save.settings.light = v; NR.save.saveSettings(); NR.quality.setOverride('light', v); }, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      bindRange('sRes', 'vRes', (v) => {
        NR.save.settings.res = v; NR.save.saveSettings();
        NR.quality.state.renderScale = v / 100;
        NR.quality.state.dynRes = false;
        NR.quality.apply();
      }, (v) => v + '%');
      bindRange('sFps', 'vFps', (v) => { NR.save.settings.targetFps = v; NR.save.saveSettings(); NR.quality.state.targetFps = v; }, (v) => v + ' fps');
      bindRange('sMaster', 'vMaster', (v) => { NR.save.settings.master = v; NR.save.saveSettings(); NR.audio.setVolume('master', v / 100); }, (v) => v + '%');
      bindRange('sMusic', 'vMusic', (v) => { NR.save.settings.music = v; NR.save.saveSettings(); NR.audio.setVolume('music', v / 100); }, (v) => v + '%');
      bindRange('sSfx', 'vSfx', (v) => { NR.save.settings.sfx = v; NR.save.saveSettings(); NR.audio.setVolume('sfx', v / 100); }, (v) => v + '%');

      const seg = (id, fn) => {
        document.querySelectorAll('#' + id + ' button').forEach(btn => {
          btn.addEventListener('click', () => {
            const v = btn.getAttribute('data-v');
            fn(v === '1');
            this.syncSettings();
            NR.audio.play('ui');
          });
        });
      };
      seg('segDyn', (on) => {
        NR.save.settings.dynRes = on; NR.save.saveSettings();
        NR.quality.state.dynRes = on;
        if (!on) { NR.quality.state.renderScale = 1; NR.quality.apply(); }
      });
      seg('segDebug', (on) => { NR.hud.toggleDebug(on); });
    },

    syncSettings() {
      const s = NR.save.settings;
      const setSeg = (id, active) => {
        document.querySelectorAll('#' + id + ' button').forEach(b => b.classList.toggle('on', b.getAttribute('data-q') === active || b.getAttribute('data-v') === active));
      };
      setSeg('segQuality', s.quality || 'AUTO');
      setSeg('segDyn', s.dynRes ? '1' : '0');
      setSeg('segDebug', NR.hud && NR.hud.debug ? '1' : '0');
      const setRange = (id, v) => { const el = document.getElementById(id); if (el) { el.value = v; const ev = new Event('input'); el.dispatchEvent(ev); } };
      // set values without firing the handlers twice
      const raw = (id, labelId, v, fmt) => {
        const el = document.getElementById(id); if (el) el.value = v;
        const lab = document.getElementById(labelId); if (lab) lab.textContent = fmt ? fmt(v) : v;
      };
      raw('sShadow', 'vShadow', s.shadow === null || s.shadow === undefined ? 2 : s.shadow, (v) => ['OFF', 'LOW', 'HIGH', 'ULTRA'][v]);
      raw('sTex', 'vTex', s.tex === null || s.tex === undefined ? 2 : s.tex, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      raw('sView', 'vView', s.view === null || s.view === undefined ? 2 : s.view, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      raw('sDensity', 'vDensity', s.density === null || s.density === undefined ? 2 : s.density, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      raw('sFx', 'vFx', s.fx === null || s.fx === undefined ? 2 : s.fx, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      raw('sLight', 'vLight', s.light === null || s.light === undefined ? 2 : s.light, (v) => ['LOW', 'MED', 'HIGH', 'ULTRA'][v]);
      raw('sRes', 'vRes', s.res || 100, (v) => v + '%');
      raw('sFps', 'vFps', s.targetFps || 60, (v) => v + ' fps');
      raw('sMaster', 'vMaster', s.master, (v) => v + '%');
      raw('sMusic', 'vMusic', s.music, (v) => v + '%');
      raw('sSfx', 'vSfx', s.sfx, (v) => v + '%');
    },

    applySavedSettings() {
      const s = NR.save.settings;
      NR.audio.setVolume('master', (s.master === undefined ? 80 : s.master) / 100);
      NR.audio.setVolume('music', (s.music === undefined ? 55 : s.music) / 100);
      NR.audio.setVolume('sfx', (s.sfx === undefined ? 85 : s.sfx) / 100);
      NR.quality.state.targetFps = s.targetFps || 60;
      NR.quality.state.dynRes = s.dynRes !== false;
      ['shadow', 'tex', 'view', 'density', 'fx', 'light'].forEach(k => {
        if (s[k] !== null && s[k] !== undefined) NR.quality.setOverride(k, s[k]);
      });
      NR.quality.setLevel(s.quality || 'AUTO');
      if (NR.hud) NR.hud.toggleDebug(!!s.debug);
      this.syncSettings();
    },

    open(which) {
      this.closeAll(true);
      const map = { settings: 'sheetSettings', controls: 'sheetControls', about: 'sheetAbout', pause: 'sheetPause' };
      const el = this.el[map[which]];
      if (el) el.classList.remove('hidden');
      if (which === 'pause') {
        const pr = document.getElementById('pauseRegion');
        if (pr) pr.textContent = NR.regions.regionAt(NR.player.state.pos.x, NR.player.state.pos.z).name;
        const pc = document.getElementById('pauseCoins');
        if (pc) pc.textContent = NR.missions.coins;
      }
      NR.audio.play('ui');
    },

    closeAll(keepPause) {
      ['sheetSettings', 'sheetControls', 'sheetAbout'].forEach(k => { if (this.el[k]) this.el[k].classList.add('hidden'); });
      if (this.el.sheetPause) this.el.sheetPause.classList.add('hidden');
      if (this._fromPause && !keepPause) { this._fromPause = false; if (NR.game && NR.game.state === 'paused') NR.game.resume(); }
    },

    showMenu(show) {
      if (this.el.menu) this.el.menu.classList.toggle('hidden', !show);
      if (show) {
        if (NR.save.read) {
          NR.save.read('slot1').then(data => {
            const btn = this.el.btnContinue;
            if (!btn) return;
            if (data) {
              btn.disabled = false;
              const t = new Date(data.savedAt || Date.now());
              btn.querySelector('small').textContent = 'saved ' + t.toLocaleString() + ' · كمّل من هنا';
            } else {
              btn.disabled = true;
              btn.querySelector('small').textContent = 'no save yet · مفيش حفظ لسه';
            }
          });
        }
      }
    },

    showHud(show) {
      if (this.el.hud) this.el.hud.classList.toggle('hidden', !show);
      if (NR.input) NR.input.setTouchVisible(show && NR.input.touchMode);
      const pb = document.getElementById('pauseBtn');
      if (pb) pb.classList.toggle('show', !!show);
    },

    boot(progress, msg) {
      if (this.el.barFill) this.el.barFill.style.width = Math.round(progress * 100) + '%';
      if (this.el.bootMsg && msg) this.el.bootMsg.textContent = msg;
    },

    bootDone() {
      if (this.el.boot) this.el.boot.classList.add('hidden');
    },

    setBuild(id) { if (this.el.buildId) this.el.buildId.textContent = id; }
  };

  NR.ui = UI;
})();

/* ==== src/game/game.js ==== */
/* NO RULES — game/game.js
   Boot, the frame loop and the glue between every system. Also hosts the
   automated self-test used to verify movement, physics, events and streaming. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const params = new URLSearchParams(location.search);
  if (params.has('debug')) NR.debugMode = true;
  if (params.has('verbose')) NR_VERBOSE = true;

  const G = {
    state: 'boot',              // boot | menu | playing | paused
    renderer: null, scene: null, camera: null,
    clock: 0, frame: 0, lastTime: 0, accum: 0,
    spawn: { x: 0, y: 3, z: 40 },
    autosaveTimer: 60,
    testMode: params.has('test'),
    testResults: null,
    ready: false,

    /* ---------------- boot ---------------- */
    async init() {
      const t0 = performance.now();
      NR.ui.init();
      NR.ui.setBuild((window.NR_BUILD || 'dev'));
      NR.ui.boot(0.02, 'reading device capabilities…');
      await nextFrame();

      /* renderer + scene */
      NR.quality.detect();
      const software = NR.quality.device.software;
      const canvas = document.getElementById('view');
      const renderer = new THREE.WebGLRenderer({
        canvas: canvas, antialias: !software && !NR.quality.device.mobile,
        powerPreference: 'high-performance', stencil: false, depth: true
      });
      renderer.setSize(window.innerWidth, window.innerHeight, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.16;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.info.autoReset = false;
      this.renderer = renderer;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x9fc4d8);
      scene.fog = new THREE.Fog(0x9fc4d8, 180, 400);
      this.scene = scene;

      const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.15, 3200);
      this.camera = camera;
      NR.ui.boot(0.08, 'loading settings…');
      await NR.save.init();
      NR.ui.boot(0.14, 'starting audio engine…');

      NR.audio.init();
      NR.ui.boot(0.2, 'detecting quality profile…');
      NR.quality.init(renderer, scene, camera);
      NR.ui.applySavedSettings();
      if (params.has('q')) NR.quality.setLevel(String(params.get('q')).toUpperCase());
      NR.textures.setAnisotropy(NR.quality.profile().aniso);

      NR.ui.boot(0.3, 'building the world of NEW ZERO…');
      NR.perf.init(renderer);
      NR.world.init(scene, camera, renderer);
      NR.player.create(scene);
      NR.cam.init(camera);
      NR.vehicles.init(scene);
      NR.npc.init(scene);
      NR.missions.init(scene);
      NR.hud.init();
      NR.input.init({ canvas: canvas, lookZone: document.getElementById('hud') });
      this._wireEvents();

      /* quality changes must reach the world and the materials */
      NR.quality.onChange((p) => {
        NR.world.setQuality(p);
        NR.textures.setAnisotropy(p.aniso);
      });

      /* place the player at the city spawn and preload the first chunks */
      const sp = NR.regions.spawn('zero-center');
      this.spawn = { x: sp.x, y: sp.y, z: sp.z };
      NR.player.teleport(sp.x, sp.y, sp.z);
      NR.cam.yaw = 0;

      const preloadStart = performance.now();
      let lastCount = 0;
      for (let i = 0; i < 120; i++) {
        NR.world.update(0.016, NR.player.state.pos, 0);
        const n = NR.world.chunks.size;
        if (n !== lastCount) { lastCount = n; NR.ui.boot(0.3 + Math.min(0.6, n / 24 * 0.6), 'streaming chunks… ' + n); }
        if (n >= 9 || performance.now() - preloadStart > 9000) break;
        await nextFrame();
      }
      NR.ui.boot(0.95, 'ready');
      NR.ui.bootDone();
      this.ready = true;

      /* menu or straight into the game */
      if (params.has('region')) {
        const rid = params.get('region');
        const rsp = NR.regions.spawn(rid);
        NR.player.teleport(rsp.x, rsp.y, rsp.z);
        NR.world.teleportAway();
        for (let i = 0; i < 60; i++) { NR.world.update(0.05, NR.player.state.pos, 1); if (NR.world.chunks.size >= 9) break; await nextFrame(); }
      }
      if (params.has('play') || this.testMode || params.has('region')) {
        this.newGame(true);
        if (params.has('region')) {
          const rsp = NR.regions.spawn(params.get('region'));
          NR.player.teleport(rsp.x, rsp.y + 1, rsp.z);
          NR.cam.yaw = params.has('yaw') ? Number(params.get('yaw')) : 0;
          NR.cam.pitch = params.has('pitch') ? Number(params.get('pitch')) : -0.12;
          if (params.has('hour')) NR.world.timeOfDay = Number(params.get('hour'));
          if (params.has('event')) setTimeout(() => NR.norules.start(params.get('event'), false), 1200);
          NR.hud.toggleDebug(params.has('debug'));
        }
      } else {
        this.state = 'menu';
        NR.ui.showMenu(true);
        NR.ui.showHud(false);
      }
      this.lastTime = performance.now();
      requestAnimationFrame(this._loop.bind(this));

      NR.log('game', 'booted in ' + Math.round(performance.now() - t0) + ' ms', NR.quality.info());
      if (this.testMode) this._runTests();
      return this;
    },

    _wireEvents() {
      const p = NR.player;
      p.events.onJump = (n) => NR.audio.play(n === 2 ? 'doublejump' : 'jump');
      p.events.onLand = (v) => { NR.audio.play('land'); if (v > 18) NR.cam.addShake(0.18); };
      p.events.onStep = (stride) => { if (Math.random() < 0.85) NR.audio.play('step'); };
      p.events.onSwim = () => NR.audio.play('splash');
      p.events.onEnterWater = () => { NR.audio.play('splash'); NR.cam.addShake(0.1); };
      NR.norules.onMessage = (name, sub, kind) => { if (kind === 'end' && NR.hud) NR.hud.toast(name + ' ended'); };
      window.addEventListener('resize', () => this._resize());
      document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'playing') this.pause(); });
    },

    _resize() {
      const w = window.innerWidth, h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    },

    /* ---------------- game flow ---------------- */
    newGame(skipMenu) {
      NR.norules.reset();
      NR.missions.reset();
      NR.vehicles.list.slice().forEach(v => NR.vehicles.remove(v));
      NR.npc.clear();
      const sp = NR.regions.spawn('zero-center');
      NR.player.teleport(sp.x, sp.y, sp.z);
      NR.player.state.scale = 1;
      NR.player.state.firstPerson = false;
      NR.cam.yaw = 0; NR.cam.pitch = -0.15;
      NR.missions.addCoins(50);
      NR.hud.setCoins(NR.missions.coins);
      NR.hud.setLevel(1, 0);
      NR.audio.init();
      NR.audio.startMusic();
      NR.audio.setRegion('ZERO CENTER');
      this.state = 'playing';
      NR.ui.showMenu(false);
      NR.ui.showHud(true);
      NR.input.setTouchVisible(NR.input.touchMode);
      NR.hud.toast('Welcome to NEW ZERO. The rules change here.');
      if (NR.input.canvas && NR.input.canvas.focus) NR.input.canvas.focus();
      NR.log('game', 'new game started');
    },

    async continueGame() {
      const data = await NR.save.read('slot1');
      if (!data) { this.newGame(); return; }
      this.newGame(true);
      try {
        NR.player.load(data.player);
        NR.missions.load(data.missions, NR.player);
        NR.vehicles.load(data.vehicles);
        NR.norules.reset();
        if (data.timeOfDay !== undefined) NR.world.timeOfDay = data.timeOfDay;
        NR.hud.toast('Loaded your save');
      } catch (e) { NR.log('game', 'load failed', e); }
    },

    async saveGame() {
      const data = {
        player: NR.player.save(), missions: NR.missions.save(), vehicles: NR.vehicles.save(),
        timeOfDay: NR.world.timeOfDay, savedAt: Date.now(),
        region: NR.regions.regionAt(NR.player.state.pos.x, NR.player.state.pos.z).id
      };
      const ok = await NR.save.write('slot1', data);
      if (ok) { NR.hud.toast('Game saved'); NR.audio.play('ui'); }
      else NR.hud.toast('Save failed');
      return ok;
    },

    pause() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      NR.input.clearEdges();
      NR.ui.open('pause');
      NR.audio.engine(false);
    },

    resume() {
      if (this.state !== 'paused') return;
      NR.ui.closeAll();
      this.state = 'playing';
      this.lastTime = performance.now();
      if (NR.vehicles.driving) NR.audio.engine(true);
    },

    quitToMenu() {
      this.state = 'menu';
      NR.audio.stopMusic();
      NR.audio.engine(false);
      NR.ui.showHud(false);
      NR.ui.showMenu(true);
      NR.hud.setSpeed(null);
    },

    /* ---------------- the frame ---------------- */
    _loop(now) {
      requestAnimationFrame(this._loop.bind(this));
      let dt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      if (!(dt > 0)) dt = 0.016;
      dt = Math.min(dt, 0.1);

      if (this.state === 'menu') {
        this.clock += dt;
        NR.world.update(dt, NR.player.state.pos, 1);
        NR.cam.orbit(dt, new THREE.Vector3(NR.player.state.pos.x, NR.player.state.pos.y, NR.player.state.pos.z), 34, 16);
        this.renderer.info.reset();
        this.renderer.render(this.scene, this.camera);
        NR.perf.tick(dt, { chunks: NR.world.chunks.size, visible: NR.world.stats.visibleChunks });
        return;
      }
      if (this.state !== 'playing') return;

      NR.perf.beginFrame();
      this.clock += dt;
      this.frame++;

      const input = NR.input;
      input.update(dt);

      /* actions */
      if (input.pressed('pause')) { input.clearEdges(); this.pause(); return; }
      if (input.pressed('debug')) NR.hud.toggleDebug();
      if (input.pressed('view') && !NR.vehicles.driving) NR.cam.toggleView(NR.player);
      if (input.pressed('vehicle')) NR.vehicles.toggle(NR.player, input);
      if (input.pressed('interact')) {
        if (NR.vehicles.driving) NR.vehicles.exit(NR.player);
        else if (!NR.player.tryCarry()) NR.audio.play('deny');
        else NR.audio.play('interact');
      }
      if (input.pressed('event') && NR.debugMode) {
        const name = NR.norules.triggerRandom();
        if (!name) NR.hud.toast('every event is already running');
      }

      /* world rules first: gravity/time feed everything else */
      NR.norules.update(dt, NR.player);
      const rules = NR.norules;
      const wdt = dt * (NR.vehicles.driving ? 1 : rules.timeScale);

      NR.player.update(dt, input, NR.world, rules);
      NR.vehicles.update(dt, input, NR.player, rules);
      NR.vehicles.maintain(NR.player, NR.quality.profile());
      NR.npc.maintain(NR.player, NR.quality.profile());
      NR.npc.update(dt, NR.player, rules.timeScale);
      NR.cam.update(dt, NR.player, input);

      const region = NR.regions.regionAt(NR.player.state.pos.x, NR.player.state.pos.z);
      if (region.id !== this._regionId) {
        this._regionId = region.id;
        NR.audio.setRegion(region.name);
        NR.hud.setRegion(region.name);
        NR.hud.toast(region.name + ' — ' + region.blurb);
      }
      NR.missions.update(dt, NR.player, region.id);

      const ws = NR.world.update(wdt, NR.player.state.pos, rules.timeScale);
      NR.perf.endCpu();

      input.clearEdges();

      NR.hud.update(dt, { player: NR.player, region: region, missions: NR.missions, rules: rules });

      /* adaptive quality + benchmark */
      NR.quality.update(dt);
      if (!NR.quality._benchDone && this.clock > 5) NR.quality.benchmarkResult(NR.perf.fps);

      /* autosave */
      this.autosaveTimer -= dt;
      if (this.autosaveTimer <= 0) { this.autosaveTimer = 60; this.saveGame(); }

      /* render */
      this.renderer.info.reset();
      this.renderer.render(this.scene, this.camera);
      NR.perf.tick(dt, {
        visible: ws.visibleChunks, chunks: ws.chunksLoaded, region: region.name,
        physicsMs: 0
      });
    },

    /* ---------------- automated self-test ---------------- */
    async _runTests() {
      const results = { passed: [], failed: [], info: {}, perf: {} };
      const assert = (name, cond, detail) => {
        if (cond) results.passed.push(name + (detail ? ' — ' + detail : ''));
        else results.failed.push(name + (detail ? ' — ' + detail : ''));
      };
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const fpsWindow = (ms) => new Promise(r => {
        const samples = [];
        const id = setInterval(() => samples.push(NR.perf.fps), 100);
        setTimeout(() => { clearInterval(id); r(samples); }, ms);
      });

      await wait(1200);
      results.info.quality = NR.quality.info();
      results.info.device = NR.quality.device;
      results.info.chunksAfterBoot = NR.world.chunks.size;
      assert('world streamed chunks', NR.world.chunks.size >= 4, NR.world.chunks.size + ' chunks');

      /* --- movement --- */
      const p = NR.player.state;
      const start = { x: p.pos.x, z: p.pos.z };
      NR.input.simulate('forward', true);
      await wait(1600);
      NR.input.simulate('forward', false);
      const moved = Math.hypot(p.pos.x - start.x, p.pos.z - start.z);
      assert('walking moves the player', moved > 2, moved.toFixed(2) + ' m');

      /* --- jump + gravity --- */
      const y0 = p.pos.y;
      NR.input.simulate('jump', true);
      await wait(120);
      NR.input.simulate('jump', false);
      const y1 = p.pos.y;
      assert('jump lifts the player', y1 > y0 + 0.2, (y1 - y0).toFixed(2) + ' m');
      await wait(900);
      assert('gravity brings the player down', p.pos.y <= y1 + 0.05, 'y=' + p.pos.y.toFixed(2));

      /* --- camera --- */
      const beforeYaw = NR.cam.yaw;
      NR.input.simulate('lookX', 200);
      await wait(120);
      assert('camera look responds', Math.abs(NR.cam.yaw - beforeYaw) > 0.01, 'yaw ' + NR.cam.yaw.toFixed(2));
      NR.cam.toggleView(NR.player);
      assert('first person toggles', NR.player.state.firstPerson === true);
      NR.cam.toggleView(NR.player);

      /* --- events --- */
      const evTests = ['ZERO GRAVITY', 'REVERSE GRAVITY', 'GIANT MODE', 'MINI WORLD', 'TIME FREEZE', 'SUPER JUMP', 'FLOOD CITY', 'SKY WORLD', 'CHAOS MODE', 'SPEED WORLD'];
      results.info.events = {};
      for (const name of evTests) {
        NR.norules.active.length = 0; NR.norules.queue.length = 0; NR.norules.autoEnabled = false;
        NR.norules.reset(); NR.norules.autoEnabled = false;
        const ok = NR.norules.start(name, true);
        await wait(260);
        const st = NR.norules.status();
        results.info.events[name] = { started: ok, status: st, playerScale: +NR.player.state.scale.toFixed(2) };
        assert('event ' + name, ok, 'gravity ' + st.gravity + ' time x' + st.timeScale + ' scale ' + st.scale);
        NR.norules.stop(name, true);
        await wait(80);
      }
      // conflict rule
      NR.norules.reset(); NR.norules.autoEnabled = false;
      NR.norules.start('ZERO GRAVITY', true);
      const conflict = NR.norules.start('REVERSE GRAVITY', true);
      assert('incompatible events are blocked', conflict === false && NR.norules.queue.length === 1, 'queued: ' + NR.norules.queue.join(','));
      NR.norules.reset(); NR.norules.autoEnabled = false;
      NR.player.state.scale = 1;

      /* --- vehicle --- */
      const car = NR.vehicles.spawnNear(p.pos.x + 2, p.pos.z + 2, 'car');
      const entered = NR.vehicles.toggle(NR.player, NR.input);
      assert('vehicle enter', entered === true && NR.vehicles.driving === true);
      NR.input.simulate('forward', true);
      await wait(1200);
      NR.input.simulate('forward', false);
      assert('vehicle drives', car.speed > 1, 'speed ' + car.speed.toFixed(1) + ' m/s');
      NR.vehicles.exit(NR.player);
      assert('vehicle exit', NR.vehicles.driving === false);

      /* --- save / load --- */
      const saved = await this.saveGame();
      const loaded = await NR.save.read('slot1');
      assert('save + load round trip', saved && loaded && loaded.player && Math.abs(loaded.player.x - p.pos.x) < 1, loaded ? 'savedAt ' + new Date(loaded.savedAt).toISOString() : 'none');

      /* --- streaming across regions --- */
      const regionIds = ['zero-center', 'lost-dunes', 'skyland', 'under-zero', 'fun-island'];
      results.info.regions = {};
      for (const id of regionIds) {
        const sp = NR.regions.spawn(id);
        NR.player.teleport(sp.x, sp.y, sp.z);
        NR.world.teleportAway();
        const t = performance.now();
        let built = 0;
        for (let i = 0; i < 40; i++) { NR.world.update(0.05, NR.player.state.pos, 1); if (NR.world.chunks.size >= 4) break; await wait(60); }
        built = NR.world.chunks.size;
        results.info.regions[id] = { chunks: built, ms: Math.round(performance.now() - t), ground: +NR.regions.heightAt(sp.x, sp.z).toFixed(1) };
        assert('region ' + id + ' streams', built >= 3, built + ' chunks in ' + Math.round(performance.now() - t) + ' ms');
        await wait(200);
      }

      /* --- performance windows --- */
      NR.player.teleport(NR.regions.spawn('zero-center').x, NR.regions.spawn('zero-center').y, NR.regions.spawn('zero-center').z);
      NR.world.teleportAway();
      for (let i = 0; i < 40; i++) { NR.world.update(0.05, NR.player.state.pos, 1); if (NR.world.chunks.size >= 9) break; await wait(60); }
      await wait(1500);
      results.perf.city = NR.perf.summary(2);
      results.perf.snapshot = NR.perf.snapshot();
      results.perf.quality = NR.quality.info();
      results.perf.history = NR.perf.history.slice(-40);

      results.done = true;
      results.summary = results.passed.length + ' passed, ' + results.failed.length + ' failed';
      this.testResults = results;
      window.__NRTEST = results;
      document.title = 'NRTEST ' + results.summary;
      NR.log('test', results.summary, results.failed);
    }
  };

  function nextFrame() { return new Promise(r => requestAnimationFrame(() => r())); }

  NR.game = G;
  window.addEventListener('DOMContentLoaded', () => {
    G.init().catch((e) => {
      console.error(e);
      const msg = document.getElementById('bootMsg');
      if (msg) msg.textContent = 'startup error: ' + (e && e.message ? e.message : e);
    });
  });
})();
