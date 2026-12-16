
/* ==== src/world/gen.js ==== */
/* NO RULES — world/gen.js
   Deterministic chunk layout generator. Self-contained on purpose: the same
   function runs on the main thread and inside the Web Worker that prepares
   chunks ahead of the player. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});

  /* --- pure helpers, duplicated inside the worker source on purpose --- */
  function layout(cx, cz, size, density, regionId, regionCx, regionCz, regionRadius, groundAtCenter) {
    function hash2(x, y) {
      let h = (x | 0) * 374761393 + (y | 0) * 668265263;
      h = (h ^ (h >>> 13)) * 1274126177;
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }
    function rng(seed) {
      let a = seed >>> 0;
      return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const rand = rng((cx * 73856093) ^ (cz * 19349663) ^ 0x9e3779b9);
    const ox = cx * size, oz = cz * size;
    const out = { buildings: [], trees: [], rocks: [], lamps: [], roads: [], props: [], platforms: [], pads: [], cars: [], lights: [], parks: [], roofs: [], signs: [] };

    // distance from this chunk centre to the region centre drives the mix
    const midX = ox + size / 2, midZ = oz + size / 2;
    const dRegion = Math.hypot(midX - regionCx, midZ - regionCz) / (regionRadius || 1);
    const urban = Math.max(0, 1 - dRegion) * density;

    const isCity = regionId === 'zero-center';
    const isDunes = regionId === 'lost-dunes';
    const isSky = regionId === 'skyland';
    const isUnder = regionId === 'under-zero';
    const isFun = regionId === 'fun-island';

    /* ---- street grid for the city: roads every 40m ---- */
    if (isCity || isFun || isUnder) {
      const roadStep = isCity ? 40 : 56;
      const startX = Math.floor((ox) / roadStep) * roadStep;
      const startZ = Math.floor((oz) / roadStep) * roadStep;
      for (let rx = startX; rx <= ox + size; rx += roadStep) {
        if (rx < ox - 1 || rx > ox + size + 1) continue;
        out.roads.push({ x: rx - ox, z: size / 2, w: 7, len: size, rot: Math.PI / 2 });
      }
      for (let rz = startZ; rz <= oz + size; rz += roadStep) {
        if (rz < oz - 1 || rz > oz + size + 1) continue;
        out.roads.push({ x: size / 2, z: rz - oz, w: 7, len: size, rot: 0 });
      }
    }

    /* ---- buildings ---- */
    if (isCity || isUnder || isFun) {
      const roadStep = isCity ? 40 : 56;
      const block = roadStep - 8;
      const count = isCity ? 3 : isFun ? 2 : isUnder ? 3 : 1;
      for (let i = 0; i < count; i++) {
        for (let j = 0; j < count; j++) {
          const gx = ox + 8 + i * block + block / 2;
          const gz = oz + 8 + j * block + block / 2;
          if (gx < ox || gx > ox + size || gz < oz || gz > oz + size) continue;
          if (isCity && rand() > 0.82) {
            // a park block: no building, grass and benches instead
            out.parks.push({ x: gx - ox, z: gz - oz, w: block * 0.92, d: block * 0.92 });
            for (let t = 0; t < 4; t++) out.trees.push({ x: gx - ox + (rand() - 0.5) * block * 0.7, z: gz - oz + (rand() - 0.5) * block * 0.7, s: 0.9 + rand() * 0.6, type: 'round' });
            out.props.push({ x: gx - ox, z: gz - oz + block * 0.3, type: 'bench', rot: 0 });
            continue;
          }
          if (rand() > 0.22 + urban * 0.7) continue;
          const w = 9 + rand() * (isCity ? 12 : 8);
          const d = 9 + rand() * (isCity ? 12 : 8);
          const distToCore = Math.hypot(gx - regionCx, gz - regionCz) / (regionRadius || 1);
          let h = (isCity ? 12 + rand() * 58 * Math.max(0.18, 1 - distToCore) : 8 + rand() * 14);
          if (isUnder) h = 8 + rand() * 22;
          if (isFun) h = 6 + rand() * 10;
          const type = h > 34 ? 'tower' : h > 18 ? 'block' : (rand() > 0.5 ? 'shop' : 'house');
          out.buildings.push({
            x: gx - ox, z: gz - oz, w: w, d: d, h: h,
            rot: 0,
            type: type, interior: type !== 'tower' && rand() > 0.45,
            seed: Math.floor(rand() * 1e6)
          });
          // rooftop clutter: AC boxes and antennas
          const roofN = 1 + Math.floor(rand() * 2);
          for (let r = 0; r < roofN; r++) {
            out.roofs.push({
              x: gx - ox + (rand() - 0.5) * w * 0.6, z: gz - oz + (rand() - 0.5) * d * 0.6,
              h: h, s: rand(), type: rand() > 0.55 ? 'antenna' : 'ac'
            });
          }
          // lit shop front at street level + a neon sign above it
          if (type !== 'tower') {
            const neon = [0x37f2d0, 0xff3d81, 0xffd24a, 0x7b6bff][Math.floor(rand() * 4)];
            // storefront + neon sign on every side so the street reads from any angle
            const faces = [
              { dx: 0, dz: d / 2 + 0.12, rot: 0, span: w },
              { dx: 0, dz: -d / 2 - 0.12, rot: Math.PI, span: w },
              { dx: w / 2 + 0.12, dz: 0, rot: Math.PI / 2, span: d },
              { dx: -w / 2 - 0.12, dz: 0, rot: -Math.PI / 2, span: d }
            ];
            for (const f of faces) {
              out.signs.push({ x: gx - ox + f.dx, z: gz - oz + f.dz, y: 1.6, w: f.span * 0.5, h: 1.9, rot: f.rot, color: 0xc9b68f });
              if (rand() > 0.5) out.signs.push({ x: gx - ox + f.dx * 1.02, z: gz - oz + f.dz * 1.02, y: 4.2, w: f.span * 0.34, h: 0.6, rot: f.rot, color: neon });
            }
          }
        }
      }
    }

    /* ---- ruins / temples in the desert ---- */
    if (isDunes && rand() > 0.55) {
      const n = 2 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        out.buildings.push({
          x: rand() * size, z: rand() * size, w: 6 + rand() * 10, d: 6 + rand() * 10, h: 4 + rand() * 12,
          rot: rand() * Math.PI, type: 'ruin', interior: false, seed: Math.floor(rand() * 1e6)
        });
      }
    }

    /* ---- trees ---- */
    const treeCount = Math.round((isDunes ? 2 : isSky ? 14 : isFun ? 10 : 6) * density * (isCity ? 0.6 : 1));
    for (let i = 0; i < treeCount; i++) {
      out.trees.push({ x: rand() * size, z: rand() * size, s: 0.7 + rand() * 0.9, type: rand() > 0.6 ? 'pine' : 'round' });
    }

    /* ---- rocks ---- */
    const rockCount = Math.round((isDunes ? 18 : isUnder ? 14 : isSky ? 8 : 4) * density);
    for (let i = 0; i < rockCount; i++) {
      out.rocks.push({ x: rand() * size, z: rand() * size, s: 0.6 + rand() * 2.4, ry: rand() * Math.PI });
    }

    /* ---- street lamps along roads ---- */
    if (isCity || isFun || isUnder) {
      for (let i = 0; i < 6; i++) {
        out.lamps.push({ x: 6 + rand() * (size - 12), z: 6 + rand() * (size - 12) });
      }
    }

    /* ---- street props: barriers, crates, benches ---- */
    if (isCity) {
      const pc = Math.round(9 * density);
      const kinds = ['crate', 'barrier', 'bench', 'planter', 'kiosk', 'busstop'];
      for (let i = 0; i < pc; i++) {
        const r = rand();
        const type = r > 0.78 ? 'busstop' : r > 0.62 ? 'kiosk' : r > 0.46 ? 'planter' : r > 0.28 ? 'bench' : r > 0.12 ? 'barrier' : 'crate';
        out.props.push({ x: rand() * size, z: rand() * size, type: type, rot: type === 'busstop' || type === 'kiosk' ? 0 : rand() * Math.PI });
      }
    }

    /* ---- region set pieces: palms, ruins, crystals, cranes, booths ---- */
    {
      const edge = 9;
      const pick = (a, b) => a + rand() * (b - a);
      // keep set pieces out of buildings and off the roads
      const free = (x, z, pad) => {
        for (const b of out.buildings) {
          if (Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad) return false;
        }
        for (const r of out.roads) {
          if (r.rot === 0 ? Math.abs(z - r.z) < r.w / 2 + pad : Math.abs(x - r.x) < r.w / 2 + pad) return false;
        }
        return true;
      };
      const spot = (pad) => {
        for (let tries = 0; tries < 6; tries++) {
          const x = pick(edge, size - edge), z = pick(edge, size - edge);
          if (free(x, z, pad)) return { x: x, z: z };
        }
        return null;
      };
      if (isDunes) {
        const palms = 1 + Math.floor(rand() * 3);
        for (let i = 0; i < palms; i++) {
          const p = spot(3); if (!p) continue;
          const sc = 0.85 + rand() * 0.5, ry = rand() * Math.PI * 2;
          out.props.push({ x: p.x, z: p.z, type: 'palmTrunk', rot: ry, s: sc });
          out.props.push({ x: p.x, z: p.z, type: 'palmTop', rot: ry, s: sc, y: 5.7 });
        }
        if (rand() > 0.4) {
          const p = spot(6);
          if (p) out.props.push({ x: p.x, z: p.z, type: 'ruinArch', rot: rand() * Math.PI, s: 0.9 + rand() * 0.5 });
        }
      } else if (isUnder) {
        const n = 2 + Math.floor(rand() * 3);
        for (let i = 0; i < n; i++) {
          const p = spot(3); if (!p) continue;
          out.props.push({ x: p.x, z: p.z, type: 'crystal', rot: rand() * Math.PI * 2, s: 1.4 + rand() * 1.6 });
        }
      } else if (isSky) {
        if (rand() > 0.3) {
          const p = spot(4);
          if (p) out.props.push({ x: p.x, z: p.z, type: 'crane', rot: rand() * Math.PI * 2, s: 0.85 + rand() * 0.5 });
        }
      } else if (isFun) {
        const n = 1 + Math.floor(rand() * 2);
        for (let i = 0; i < n; i++) {
          const p = spot(4); if (!p) continue;
          out.props.push({ x: p.x, z: p.z, type: 'booth', rot: rand() * Math.PI * 2, s: 0.9 + rand() * 0.4 });
        }
      }
    }

    /* ---- sky islands: floating platforms with jump pads ---- */
    if (isSky) {
      const n = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        const px = 12 + rand() * (size - 24), pz = 12 + rand() * (size - 24);
        const rad = 10 + rand() * 22;
        const py = groundAtCenter + 20 + rand() * 90;
        out.platforms.push({ x: px, z: pz, r: rad, y: py, type: 'island' });
        if (rand() > 0.45) out.pads.push({ x: px, z: pz, y: py + 1.2, r: 3 });
        if (rand() > 0.6) out.trees.push({ x: px, z: pz, s: 1.2, type: 'round', onPlatform: py });
      }
    }

    /* ---- fun island: ramps and a big wheel base ---- */
    if (isFun && rand() > 0.5) {
      out.platforms.push({ x: rand() * size, z: rand() * size, r: 8 + rand() * 6, y: groundAtCenter + 6 + rand() * 10, type: 'ride' });
    }

    /* ---- parked cars ---- */
    if (isCity || isFun) {
      const roadStep = isCity ? 40 : 56;
      const c = Math.round(4 * density);
      for (let i = 0; i < c; i++) {
        // park on the kerb of a real road line: pick a line on the world grid,
        // then sit just outside the road edge
        const alongZ = rand() > 0.5;
        const line = Math.round((rand() * size + (alongZ ? ox : oz)) / roadStep) * roadStep - (alongZ ? ox : oz);
        const side = rand() > 0.5 ? 1 : -1;
        const off = side * (5.6 + rand() * 1.4);
        const x = alongZ ? line + off : rand() * size;
        const z = alongZ ? rand() * size : line + off;
        if (x < 3 || x > size - 3 || z < 3 || z > size - 3) continue;
        out.cars.push({ x: x, z: z, rot: alongZ ? 0 : Math.PI / 2, type: rand() > 0.78 ? 'van' : 'car' });
      }
    }

    /* ---- hero landmarks: exactly one chunk owns each landmark point ---- */
    {
      // the landmark stands ~44m in front of the region spawn; the chunk that owns
      // that world point builds it, and neighbouring chunks skip it
      const dz = isFun ? -80 : -44;
      const lx = regionCx - ox + 16, lz = regionCz - oz + dz;
      const inside = (x, z) => x > 2 && x < size - 2 && z > 2 && z < size - 2;
      if (isDunes) {
        const py = [[0, 0, 1.0], [30, 18, 0.62], [-26, 26, 0.45]];
        for (const p of py) { const x = lx + p[0], z = lz + p[1]; if (inside(x, z)) out.props.push({ x: x, z: z, type: 'pyramid', rot: 0, s: p[2] }); }
      } else if (isFun) {
        if (inside(lx, lz)) out.props.push({ x: lx, z: lz, type: 'wheel', rot: 0 });
      } else if (isUnder) {
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const x = lx + Math.cos(a) * 22, z = lz + Math.sin(a) * 22;
          if (inside(x, z)) out.props.push({ x: x, z: z, type: 'pillar', rot: 0 });
        }
        if (inside(lx, lz)) out.props.push({ x: lx, z: lz, type: 'obelisk', rot: 0 });
      } else if (isCity) {
        if (inside(lx, lz)) out.props.push({ x: lx, z: lz, type: 'obelisk', rot: 0 });
      } else if (isSky) {
        if (inside(lx, lz)) out.props.push({ x: lx, z: lz, type: 'obelisk', rot: 0 });
      }
    }

    /* ---- street lamps along roads ---- */
    if (isCity || isFun || isUnder) {
      for (let i = 0; i < 6; i++) {
        out.lamps.push({ x: 6 + rand() * (size - 12), z: 6 + rand() * (size - 12) });
      }
    }

    /* ---- street props: barriers, crates, benches ---- */
    if (isCity) {
      const pc = Math.round(9 * density);
      const kinds = ['crate', 'barrier', 'bench', 'planter', 'kiosk', 'busstop'];
      for (let i = 0; i < pc; i++) {
        const r = rand();
        const type = r > 0.78 ? 'busstop' : r > 0.62 ? 'kiosk' : r > 0.46 ? 'planter' : r > 0.28 ? 'bench' : r > 0.12 ? 'barrier' : 'crate';
        out.props.push({ x: rand() * size, z: rand() * size, type: type, rot: type === 'busstop' || type === 'kiosk' ? 0 : rand() * Math.PI });
      }
    }

    /* ---- sky islands: floating platforms with jump pads ---- */
    if (isSky) {
      const n = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        const px = 12 + rand() * (size - 24), pz = 12 + rand() * (size - 24);
        const rad = 10 + rand() * 22;
        const py = groundAtCenter + 20 + rand() * 90;
        out.platforms.push({ x: px, z: pz, r: rad, y: py, type: 'island' });
        if (rand() > 0.45) out.pads.push({ x: px, z: pz, y: py + 1.2, r: 3 });
        if (rand() > 0.6) out.trees.push({ x: px, z: pz, s: 1.2, type: 'round', onPlatform: py });
      }
    }

    /* ---- fun island: ramps and a big wheel base ---- */
    if (isFun && rand() > 0.5) {
      out.platforms.push({ x: rand() * size, z: rand() * size, r: 8 + rand() * 6, y: groundAtCenter + 6 + rand() * 10, type: 'ride' });
    }

    /* ---- parked cars ---- */
    if (isCity || isFun) {
      const c = Math.round(4 * density);
      const roadStep = isCity ? 40 : 56;
      for (let i = 0; i < c; i++) {
        // park along a kerb: pick a road line, sit just outside the road edge
        const lineZ = Math.floor(rand() * (size / roadStep + 1)) * roadStep - (ox % roadStep);
        const along = rand() > 0.5;
        const side = rand() > 0.5 ? 1 : -1;
        const x = along ? rand() * size : lineZ + side * (5.4 + rand() * 1.6);
        const z = along ? lineZ + side * (5.4 + rand() * 1.6) : rand() * size;
        if (x < 2 || x > size - 2 || z < 2 || z > size - 2) continue;
        out.cars.push({ x: x, z: z, rot: along ? 0 : Math.PI / 2, type: rand() > 0.78 ? 'van' : 'car' });
      }
    }

    /* ---- neon light spots in the city / underground ---- */
    if ((isCity || isUnder) && rand() > 0.35) {
      out.lights.push({ x: rand() * size, z: rand() * size, y: groundAtCenter + 6 + rand() * 10, color: rand() > 0.5 ? 0x37f2d0 : 0xff3d81, intensity: 0.8 + rand() });
    }

    out.cx = cx; out.cz = cz; out.size = size; out.region = regionId; out.groundY = groundAtCenter;
    return out;
  }

  const workerSource = [
    'const layout = ' + layout.toString() + ';',
    'self.onmessage = function (e) {',
    '  const d = e.data;',
    '  try {',
    '    const out = layout(d.cx, d.cz, d.size, d.density, d.regionId, d.regionCx, d.regionCz, d.regionRadius, d.groundY);',
    '    self.postMessage(out);',
    '  } catch (err) {',
    '    self.postMessage({ error: String(err && err.message || err), cx: d.cx, cz: d.cz });',
    '  }',
    '};'
  ].join('\n');

  NR.gen = { layout: layout, workerSource: workerSource };
})();

/* ==== src/world/regions.js ==== */
/* NO RULES — world/regions.js
   The five regions of NEW ZERO and the single continuous height field that
   stitches them into one open world. Each region owns its palette, terrain
   shape, prop mix, weather and spawn points. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  /* Region layout on the world plane (metres). World spans roughly 2.6 x 2.6 km. */
  const REGIONS = [
    {
      id: 'zero-center', name: 'ZERO CENTER', cx: 0, cz: 0, radius: 620,
      flat: true, groundY: 0, water: null,
      palette: { ground: 'asphalt', accent: 0x37f2d0, fog: 0x9fc4d8, sky: 0x8fc4e8 },
      props: { buildings: 0.9, trees: 0.35, rocks: 0.1, lamps: 0.9, cars: 0.8, peds: 1.0, parks: 0.5 },
      weather: 'clear', ambience: 'city',
      blurb: 'Neon city. Towers, shops, parks, car parks, interiors you can walk into.'
    },
    {
      id: 'skyland', name: 'SKYLAND', cx: -1250, cz: -520, radius: 520,
      flat: false, groundY: -120, water: null,
      palette: { ground: 'grass', accent: 0x9bd7ff, fog: 0xbfe0f5, sky: 0xa9d8f7 },
      props: { buildings: 0.1, trees: 0.5, rocks: 0.3, lamps: 0.1, cars: 0.05, peds: 0.2, parks: 0.7 },
      weather: 'clear', ambience: 'wind',
      blurb: 'Floating islands, rope bridges, waterfalls and jump pads over the void.'
    },
    {
      id: 'lost-dunes', name: 'LOST DUNES', cx: 1250, cz: -520, radius: 560,
      flat: false, groundY: 0, water: null,
      palette: { ground: 'sand', accent: 0xffc46b, fog: 0xe8cf9f, sky: 0xf0d9a8 },
      props: { buildings: 0.05, trees: 0.08, rocks: 0.8, lamps: 0.05, cars: 0.15, peds: 0.05, parks: 0.0 },
      weather: 'sandstorm', ambience: 'wind',
      blurb: 'Dunes, canyons, caves, temples, ruins and sandstorms.'
    },
    {
      id: 'under-zero', name: 'UNDER ZERO', cx: 0, cz: 1150, radius: 480,
      flat: false, groundY: -70, water: null, underground: true,
      palette: { ground: 'rock', accent: 0x8b6bff, fog: 0x2a2140, sky: 0x1a1428 },
      props: { buildings: 0.35, trees: 0.0, rocks: 1.0, lamps: 0.5, cars: 0.2, peds: 0.3, parks: 0.0 },
      weather: 'cave', ambience: 'cave',
      blurb: 'A buried city of tunnels, stations, labs, secret rooms and puzzles.'
    },
    {
      id: 'fun-island', name: 'FUN ISLAND', cx: 0, cz: -1250, radius: 500,
      flat: false, groundY: 0, water: 0, ocean: true,
      palette: { ground: 'sand', accent: 0xff7ab8, fog: 0xa8dcf0, sky: 0x9fd8f5 },
      props: { buildings: 0.4, trees: 0.4, rocks: 0.1, lamps: 0.5, cars: 0.2, peds: 0.8, parks: 0.8 },
      weather: 'clear', ambience: 'city',
      blurb: 'Rides, a race track, mini games, jump ramps and a big wheel.'
    }
  ];

  const byId = {};
  for (const r of REGIONS) byId[r.id] = r;

  /* ---------- terrain ---------- */
  /* Blend weights so region borders are seamless rather than hard seams. */
  function regionWeights(x, z) {
    const w = [];
    let total = 0;
    for (const r of REGIONS) {
      const d = Math.hypot(x - r.cx, z - r.cz);
      const t = U.clamp(1 - (d - r.radius * 0.55) / (r.radius * 0.85), 0, 1);
      const weight = t * t * (3 - 2 * t);
      w.push({ r: r, w: weight });
      total += weight;
    }
    if (total < 1e-4) {
      // outside every region: use the nearest one at low weight
      let best = REGIONS[0], bd = 1e9;
      for (const r of REGIONS) { const d = Math.hypot(x - r.cx, z - r.cz); if (d < bd) { bd = d; best = r; } }
      return [{ r: best, w: 1 }];
    }
    for (const it of w) it.w /= total;
    return w;
  }

  /* per-region height contributions */
  function hZeroCenter(x, z, r) {
    const d = Math.hypot(x - r.cx, z - r.cz);
    // flat city plate with a gentle rise toward the edge
    return 0 + U.smoothstep(r.radius * 0.7, r.radius * 1.05, d) * 6;
  }
  function hLostDunes(x, z, r) {
    const dunes = U.fbm((x + 4000) * 0.0016, (z + 4000) * 0.0016, 4) * 46;
    const ridge = Math.sin((x * 0.004) + Math.cos(z * 0.003) * 2) * 9;
    return dunes + ridge - 8;
  }
  function hSkyland(x, z, r) {
    // the region sits over a void: islands are separate platform meshes, the
    // "ground" here is the low cloud-sea floor far below.
    return r.groundY - 40 + U.fbm(x * 0.002, z * 0.002, 3) * 12;
  }
  function hUnderZero(x, z, r) {
    const d = Math.hypot(x - r.cx, z - r.cz);
    const basin = -r.radius * 0.0 - 70 + U.smoothstep(r.radius * 0.5, r.radius, d) * 95;
    const rough = U.fbm((x + 900) * 0.004, (z - 900) * 0.004, 3) * 9;
    return basin + rough;
  }
  function hFunIsland(x, z, r) {
    const d = Math.hypot(x - r.cx, z - r.cz);
    // island: land in the middle, sea floor outside
    const land = U.smoothstep(r.radius, r.radius * 0.45, d);
    const hill = U.fbm((x - 300) * 0.0035, (z + 300) * 0.0035, 3) * 16;
    return U.lerp(-9, 4 + hill, land);
  }

  const HEIGHT = {
    'zero-center': hZeroCenter,
    'skyland': hSkyland,
    'lost-dunes': hLostDunes,
    'under-zero': hUnderZero,
    'fun-island': hFunIsland
  };

  /* the one height function the whole game uses */
  function heightAt(x, z) {
    const ws = regionWeights(x, z);
    let h = 0;
    for (const it of ws) {
      const fn = HEIGHT[it.r.id];
      h += fn(x, z, it.r) * it.w;
    }
    // city smoothing: keep the downtown plate flat so buildings sit level
    return h;
  }

  function regionAt(x, z) {
    const ws = regionWeights(x, z);
    let best = ws[0];
    for (const it of ws) if (it.w > best.w) best = it;
    return best.r;
  }

  /* surface material key for a point (used for terrain vertex colours) */
  function surfaceAt(x, z, h, slope) {
    const r = regionAt(x, z);
    if (r.id === 'zero-center') {
      if (slope > 0.55) return 'concrete';
      // city blocks are light paving; the asphalt road meshes sit on top of them
      return 'concrete';
    }
    if (r.id === 'lost-dunes') return slope > 0.6 ? 'rock' : 'sand';
    if (r.id === 'skyland') return slope > 0.6 ? 'rock' : 'grass';
    if (r.id === 'under-zero') return slope > 0.5 ? 'rock' : 'concreteDark';
    if (r.id === 'fun-island') return h < 0.6 ? 'sand' : slope > 0.55 ? 'rock' : 'grass';
    return 'dirt';
  }

  /* water level at a point, including the FLOOD CITY event */
  NR.regions = {
    list: REGIONS, byId: byId, heightAt: heightAt, regionAt: regionAt,
    surfaceAt: surfaceAt, weights: regionWeights,
    /* water surface height for swimming tests; -Infinity means "no water" */
    waterAt(x, z) {
      const r = regionAt(x, z);
      let w = r.water === null || r.water === undefined ? -Infinity : r.water;
      if (NR.norules && NR.norules.floodLevel > -1e8) w = Math.max(w, NR.norules.floodLevel);
      return w;
    },
    /* spawn points per region */
    spawn(regionId) {
      const r = byId[regionId] || REGIONS[0];
      const h = heightAt(r.cx, r.cz);
      if (regionId === 'skyland') return { x: r.cx, y: h + 58, z: r.cz };
      return { x: r.cx, y: h + 2.2, z: r.cz + (regionId === 'zero-center' ? 40 : 0) };
    }
  };
})();

/* ==== src/world/props.js ==== */
/* NO RULES — world/props.js
   Geometry + material factories, a small geometry merger (keeps draw calls
   low) and the instancing helpers the chunk builder uses. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;

  const materials = new Map();
  const geoms = new Map();

  function mat(key, opts) {
    const cacheKey = key + (opts && opts.color !== undefined ? '|' + opts.color : '');
    let m = materials.get(cacheKey);
    if (m) return m;
    const T = NR.textures;
    const pbr = NR.quality && NR.quality.profile().lightQuality >= 1;
    const base = { color: 0xffffff, roughness: 0.85, metalness: 0.05 };
    let texName = null, color = 0xffffff, emissive = 0x000000, emissiveIntensity = 1, transparent = false, opacity = 1;
    switch (key) {
      case 'asphalt': texName = 'asphalt'; color = 0x6b7079; break;
      case 'concrete': texName = 'concrete'; color = 0xd5dae1; break;
      case 'concreteDark': texName = 'concreteDark'; color = 0x9aa2ac; break;
      case 'brick': texName = 'brick'; color = 0xd8bda9; break;
      case 'glass': texName = 'glass'; color = 0xbfe6ff; transparent = true; opacity = 0.62; base.metalness = 0.5; base.roughness = 0.15; break;
      case 'windows': color = 0x30343a; emissive = 0xffe6b0; emissiveIntensity = 1.15; break;
      case 'sand': texName = 'sand'; color = 0xf1dfb8; break;
      case 'rock': texName = 'rock'; color = 0xcfc4b4; break;
      case 'grass': texName = 'grass'; color = 0xa9d39a; break;
      case 'metal': texName = 'metal'; color = 0xdfe6ee; base.metalness = 0.6; base.roughness = 0.4; break;
      case 'neon': texName = 'neon'; color = 0xffffff; emissive = 0x66ffe0; emissiveIntensity = 1.4; break;
      case 'tile': texName = 'tile'; color = 0xffffff; break;
      case 'wood': texName = 'wood'; color = 0xffffff; break;
      case 'water': texName = 'water'; color = 0x8fd7ff; transparent = true; opacity = 0.78; base.metalness = 0.3; base.roughness = 0.1; break;
      case 'trunk': color = 0x6b4a2f; break;
      case 'leaf': color = 0x3f7a3a; break;
      case 'leafPine': color = 0x2f5f36; break;
      case 'paint': color = (opts && opts.color) || 0xdd3322; base.metalness = 0.55; base.roughness = 0.35; break;
      case 'skin': color = 0xe0b48a; break;
      case 'cloth': color = (opts && opts.color) || 0x3355aa; break;
      case 'glow': color = (opts && opts.color) || 0x37f2d0; emissive = (opts && opts.color) || 0x37f2d0; emissiveIntensity = 1.6; break;
      case 'glassDark': texName = 'glass'; color = 0x74a6c2; transparent = true; opacity = 0.78; base.metalness = 0.6; base.roughness = 0.12; break;
      case 'sidewalk': texName = 'tile'; color = 0xdfe4ea; break;
      case 'marking': color = 0xf2f4f6; emissive = 0x222222; emissiveIntensity = 0.2; break;
      case 'crystal': color = 0x8b6bff; emissive = 0x5a35d8; emissiveIntensity = 0.85; base.metalness = 0.3; base.roughness = 0.25; break;
      case 'gold': color = (opts && opts.color) || 0xffd24a; emissive = 0x806000; emissiveIntensity = 0.5; base.metalness = 0.8; base.roughness = 0.3; break;
      default: color = 0xcccccc;
    }
    if (opts && opts.color !== undefined) color = opts.color;
    const params = {
      color: color, transparent: transparent, opacity: opacity,
      metalness: base.metalness, roughness: base.roughness,
      emissive: emissive, emissiveIntensity: emissiveIntensity
    };
    if (texName) params.map = T.get(texName);
    if (pbr) {
      m = new THREE.MeshStandardMaterial(params);
    } else {
      // low-end path: cheaper lighting model, same textures
      m = new THREE.MeshLambertMaterial({ color: color, map: params.map || null, transparent: transparent, opacity: opacity, emissive: emissive });
    }
    m.name = cacheKey;
    materials.set(cacheKey, m);
    return m;
  }

  function disposeMaterials() {
    for (const m of materials.values()) m.dispose();
    materials.clear();
  }
  function refreshMaterials() {
    // quality changed: rebuild materials so PBR/lambert switch takes effect
    const old = Array.from(materials.keys());
    disposeMaterials();
    return old;
  }

  /* ---------- geometry factories (cached, shared) ---------- */
  function cached(key, factory) {
    let g = geoms.get(key);
    if (!g) { g = factory(); geoms.set(key, g); }
    return g;
  }

  function box(w, h, d) { return new THREE.BoxGeometry(w, h, d); }

  function buildingGeo(type, w, h, d) {
    // merged: main body + roof lip; interiors use a hollow variant elsewhere
    const parts = [];
    parts.push({ g: box(w, h, d), m: new THREE.Matrix4().makeTranslation(0, h / 2, 0) });
    if (type === 'tower') {
      parts.push({ g: box(w * 0.72, h * 0.18, d * 0.72), m: new THREE.Matrix4().makeTranslation(0, h + h * 0.09, 0) });
      parts.push({ g: box(w * 0.1, h * 0.3, d * 0.1), m: new THREE.Matrix4().makeTranslation(0, h + h * 0.25, 0) });
    } else if (type === 'shop') {
      parts.push({ g: box(w * 1.08, 0.5, d * 1.08), m: new THREE.Matrix4().makeTranslation(0, h + 0.25, 0) });
    } else if (type === 'ruin') {
      // broken top: a couple of staggered slabs
      parts.push({ g: box(w * 0.4, h * 0.5, d * 0.4), m: new THREE.Matrix4().makeTranslation(w * 0.2, h + h * 0.25, -d * 0.2) });
    }
    return mergeParts(parts);
  }

  function treeGeo(type) {
    const parts = [];
    if (type === 'pine') {
      parts.push({ g: new THREE.CylinderGeometry(0.22, 0.3, 2.2, 6), m: new THREE.Matrix4().makeTranslation(0, 1.1, 0) });
      for (let i = 0; i < 3; i++) {
        const r = 2.1 - i * 0.5, hh = 2.2 - i * 0.3;
        parts.push({ g: new THREE.ConeGeometry(r, hh, 7), m: new THREE.Matrix4().makeTranslation(0, 2.2 + i * 1.25 + hh / 2, 0) });
      }
    } else {
      parts.push({ g: new THREE.CylinderGeometry(0.26, 0.34, 2.6, 6), m: new THREE.Matrix4().makeTranslation(0, 1.3, 0) });
      parts.push({ g: new THREE.IcosahedronGeometry(1.9, 0), m: new THREE.Matrix4().makeTranslation(0, 3.6, 0) });
      parts.push({ g: new THREE.IcosahedronGeometry(1.3, 0), m: new THREE.Matrix4().makeTranslation(0.9, 4.6, 0.4) });
    }
    return mergeParts(parts);
  }

  function treeFarGeo() {
    return mergeParts([
      { g: new THREE.CylinderGeometry(0.3, 0.4, 2.4, 4), m: new THREE.Matrix4().makeTranslation(0, 1.2, 0) },
      { g: new THREE.ConeGeometry(1.9, 3.6, 5), m: new THREE.Matrix4().makeTranslation(0, 4.2, 0) }
    ]);
  }

  function rockGeo() {
    const g = new THREE.IcosahedronGeometry(1, 0);
    const pos = g.attributes.position;
    const r = U.rng(17);
    for (let i = 0; i < pos.count; i++) {
      const s = 0.72 + r() * 0.6;
      pos.setXYZ(i, pos.getX(i) * s, pos.getY(i) * s * 0.8, pos.getZ(i) * s);
    }
    g.computeVertexNormals();
    return g;
  }

  function lampGeo() {
    return mergeParts([
      { g: new THREE.CylinderGeometry(0.09, 0.12, 6, 5), m: new THREE.Matrix4().makeTranslation(0, 3, 0) },
      { g: box(0.5, 0.16, 1.5), m: new THREE.Matrix4().makeTranslation(0, 6, 0.6) }
    ]);
  }

  function platformGeo() {
    // an island: a cylinder with a rocky underside
    const top = new THREE.CylinderGeometry(1, 0.94, 1.2, 10);
    const under = new THREE.ConeGeometry(0.94, 3.2, 10);
    return mergeParts([
      { g: top, m: new THREE.Matrix4().makeTranslation(0, 0, 0) },
      { g: under, m: new THREE.Matrix4().makeRotationX(Math.PI).multiply(new THREE.Matrix4().makeTranslation(0, 2.1, 0)) }
    ]);
  }

  function carGeo(type) {
    if (type === 'van') {
      return mergeParts([
        { g: box(2.1, 1.5, 4.6), m: new THREE.Matrix4().makeTranslation(0, 1.15, 0) },
        { g: box(1.9, 0.7, 1.5), m: new THREE.Matrix4().makeTranslation(0, 1.95, -1.2) },
        { g: new THREE.CylinderGeometry(0.42, 0.42, 0.34, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(0.95, 0.42, 1.4)) },
        { g: new THREE.CylinderGeometry(0.42, 0.42, 0.34, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(-0.95, 0.42, 1.4)) },
        { g: new THREE.CylinderGeometry(0.42, 0.42, 0.34, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(0.95, 0.42, -1.4)) },
        { g: new THREE.CylinderGeometry(0.42, 0.42, 0.34, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(-0.95, 0.42, -1.4)) }
      ]);
    }
    return mergeParts([
      { g: box(1.9, 0.6, 4.2), m: new THREE.Matrix4().makeTranslation(0, 0.72, 0) },
      { g: box(1.6, 0.55, 1.9), m: new THREE.Matrix4().makeTranslation(0, 1.28, -0.15) },
      { g: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(0.9, 0.38, 1.3)) },
      { g: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(-0.9, 0.38, 1.3)) },
      { g: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(0.9, 0.38, -1.3)) },
      { g: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 8), m: new THREE.Matrix4().makeRotationZ(Math.PI / 2).multiply(new THREE.Matrix4().makeTranslation(-0.9, 0.38, -1.3)) }
    ]);
  }

  function pedGeo() {
    return mergeParts([
      { g: new THREE.CapsuleGeometry(0.28, 0.7, 3, 6), m: new THREE.Matrix4().makeTranslation(0, 0.95, 0) },
      { g: new THREE.SphereGeometry(0.24, 8, 6), m: new THREE.Matrix4().makeTranslation(0, 1.62, 0) },
      { g: box(0.16, 0.7, 0.16), m: new THREE.Matrix4().makeTranslation(-0.12, 0.35, 0) },
      { g: box(0.16, 0.7, 0.16), m: new THREE.Matrix4().makeTranslation(0.12, 0.35, 0) }
    ]);
  }

  function planterGeo() {
    return mergeParts([
      { g: new THREE.CylinderGeometry(0.8, 0.7, 0.6, 10), m: new THREE.Matrix4().makeTranslation(0, 0.3, 0) },
      { g: new THREE.SphereGeometry(0.62, 10, 8), m: new THREE.Matrix4().makeTranslation(0, 0.86, 0) }
    ]);
  }
  function kioskGeo() {
    return mergeParts([
      { g: box(2.6, 2.3, 2.0), m: new THREE.Matrix4().makeTranslation(0, 1.15, 0) },
      { g: box(3.0, 0.16, 2.4), m: new THREE.Matrix4().makeTranslation(0, 2.4, 0) },
      { g: box(2.2, 0.9, 0.06), m: new THREE.Matrix4().makeTranslation(0, 1.5, 1.03) }
    ]);
  }
  function busStopGeo() {
    return mergeParts([
      { g: box(0.12, 2.4, 0.12), m: new THREE.Matrix4().makeTranslation(-1.5, 1.2, 0) },
      { g: box(0.12, 2.4, 0.12), m: new THREE.Matrix4().makeTranslation(1.5, 1.2, 0) },
      { g: box(3.4, 0.14, 1.3), m: new THREE.Matrix4().makeTranslation(0, 2.45, 0) },
      { g: box(2.6, 0.1, 0.45), m: new THREE.Matrix4().makeTranslation(0, 0.5, 0.1) }
    ]);
  }
  /* ---- hero landmarks (unit size, scaled per instance) ---- */
  function pyramidGeo() {
    const g = new THREE.ConeGeometry(17, 24, 4, 1);
    g.translate(0, 12, 0);
    g.rotateY(Math.PI / 4);
    return g;
  }
  function wheelGeo() {
    const parts = [];
    const R = 9;
    const ring = new THREE.TorusGeometry(R, 0.45, 6, 26);
    parts.push({ g: ring, m: new THREE.Matrix4().makeTranslation(0, R + 8, 0) });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const spoke = box(0.35, R, 0.35);
      const m = new THREE.Matrix4().makeRotationZ(a);
      m.setPosition(Math.sin(a) * R / 2, R + 8 + Math.cos(a) * R / 2, 0);
      parts.push({ g: spoke, m: m });
      const cabin = box(2.6, 2.2, 2.2);
      parts.push({ g: cabin, m: new THREE.Matrix4().makeTranslation(Math.sin(a) * R, R + 8 + Math.cos(a) * R, 0) });
    }
    const hub = new THREE.CylinderGeometry(1.2, 1.2, 2.2, 10); hub.rotateX(Math.PI / 2);
    parts.push({ g: hub, m: new THREE.Matrix4().makeTranslation(0, R + 8, 0) });
    for (const sx of [-1, 1]) {
      const leg = box(0.9, R + 8, 0.9);
      parts.push({ g: leg, m: new THREE.Matrix4().makeTranslation(sx * (R - 2), (R + 8) / 2, 0) });
    }
    const base = box(2 * R + 4, 0.8, 8);
    parts.push({ g: base, m: new THREE.Matrix4().makeTranslation(0, 0.4, 0) });
    return mergeParts(parts);
  }
  function pillarGeo() {
    const shaft = new THREE.CylinderGeometry(1.1, 1.3, 11, 8);
    const cap = box(3, 0.7, 3);
    return mergeParts([
      { g: shaft, m: new THREE.Matrix4().makeTranslation(0, 5.5, 0) },
      { g: cap, m: new THREE.Matrix4().makeTranslation(0, 11.3, 0) }
    ]);
  }
  function obeliskGeo() {
    const body = new THREE.ConeGeometry(2.4, 26, 4);
    body.translate(0, 13, 0);
    body.rotateY(Math.PI / 4);
    return mergeParts([
      { g: box(7, 1.2, 7), m: new THREE.Matrix4().makeTranslation(0, 0.6, 0) },
      { g: body, m: new THREE.Matrix4().makeTranslation(0, 1.2, 0) }
    ]);
  }
  /* ---- region set pieces ---- */
  function palmTrunkGeo() {
    const parts = [];
    let y = 0;
    for (let i = 0; i < 5; i++) {
      const h = 1.15, r0 = 0.36 - i * 0.035, r1 = 0.31 - i * 0.035;
      const seg = new THREE.CylinderGeometry(r1, r0, h, 7);
      parts.push({ g: seg, m: new THREE.Matrix4().makeTranslation(i * 0.13, y + h / 2, 0) });
      y += h;
    }
    return mergeParts(parts);
  }
  function palmTopGeo() {
    const parts = [{ g: new THREE.SphereGeometry(0.42, 8, 6), m: new THREE.Matrix4().makeTranslation(0.5, -0.1, 0) }];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const frond = box(2.9, 0.08, 0.62);
      const m = new THREE.Matrix4().makeRotationY(a)
        .multiply(new THREE.Matrix4().makeTranslation(1.55, 0.05, 0))
        .multiply(new THREE.Matrix4().makeRotationZ(-0.42));
      parts.push({ g: frond, m: m });
    }
    return mergeParts(parts);
  }
  function crystalGeo() {
    const parts = [];
    const spec = [[0, 0, 0, 1], [1.1, 0, 0.5, 0.62], [-0.95, 0, -0.4, 0.52], [0.4, 0, -1.05, 0.44], [-0.3, 0, 1.0, 0.36]];
    for (const q of spec) {
      const oct = new THREE.OctahedronGeometry(0.75 * q[3], 0);
      oct.scale(1, 3.1, 1);
      parts.push({ g: oct, m: new THREE.Matrix4().makeTranslation(q[0], 1.9 * q[3], q[2]) });
    }
    return mergeParts(parts);
  }
  function craneGeo() {
    const parts = [];
    parts.push({ g: box(1.3, 34, 1.3), m: new THREE.Matrix4().makeTranslation(0, 17, 0) });
    parts.push({ g: box(2.4, 2.2, 2.6), m: new THREE.Matrix4().makeTranslation(0, 30, 0) });
    parts.push({ g: box(26, 0.9, 1.1), m: new THREE.Matrix4().makeTranslation(9, 33.4, 0) });
    parts.push({ g: box(8, 0.9, 1.1), m: new THREE.Matrix4().makeTranslation(-9, 33.4, 0) });
    parts.push({ g: box(1.6, 1.6, 1.6), m: new THREE.Matrix4().makeTranslation(-12, 32.4, 0) });
    parts.push({ g: box(0.14, 12, 0.14), m: new THREE.Matrix4().makeTranslation(18, 27.4, 0) });
    parts.push({ g: box(1.1, 1.1, 1.1), m: new THREE.Matrix4().makeTranslation(18, 21.4, 0) });
    return mergeParts(parts);
  }
  function ruinArchGeo() {
    const parts = [];
    for (const sx of [-1, 1]) {
      parts.push({ g: box(1.5, 7.4, 1.6), m: new THREE.Matrix4().makeTranslation(sx * 2.7, 3.7, 0) });
      parts.push({ g: box(2.1, 0.5, 2.2), m: new THREE.Matrix4().makeTranslation(sx * 2.7, 0.25, 0) });
    }
    parts.push({ g: box(7.2, 1.3, 1.8), m: new THREE.Matrix4().makeTranslation(0, 7.9, 0) });
    parts.push({ g: box(2.2, 1.1, 1.5), m: new THREE.Matrix4().makeTranslation(1.1, 9.1, 0) });
    return mergeParts(parts);
  }
  function boothGeo() {
    const parts = [];
    parts.push({ g: box(3.2, 0.35, 3.2), m: new THREE.Matrix4().makeTranslation(0, 0.18, 0) });
    parts.push({ g: box(2.7, 2.5, 2.7), m: new THREE.Matrix4().makeTranslation(0, 1.6, 0) });
    const roof = new THREE.ConeGeometry(2.5, 1.5, 4);
    parts.push({ g: roof, m: new THREE.Matrix4().makeRotationY(Math.PI / 4).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0)).setPosition(0, 3.6, 0) });
    parts.push({ g: box(1.9, 1.1, 0.12), m: new THREE.Matrix4().makeTranslation(0, 1.9, 1.36) });
    return mergeParts(parts);
  }
  function crateGeo() { return box(1, 1, 1); }
  function barrierGeo() { return mergeParts([{ g: box(2.2, 0.9, 0.25), m: new THREE.Matrix4().makeTranslation(0, 0.6, 0) }]); }
  function benchGeo() { return mergeParts([{ g: box(1.8, 0.12, 0.5), m: new THREE.Matrix4().makeTranslation(0, 0.5, 0) }, { g: box(1.8, 0.5, 0.1), m: new THREE.Matrix4().makeTranslation(0, 0.75, -0.2) }]); }

  /* ---------- geometry merge ---------- */
  function mergeParts(parts) {
    let total = 0, hasUV = true, hasNormal = true;
    const prepared = [];
    for (const p of parts) {
      const g = p.g.index ? p.g.toNonIndexed() : p.g.clone();
      g.applyMatrix4(p.m);
      if (!g.attributes.uv) hasUV = false;
      if (!g.attributes.normal) hasNormal = false;
      prepared.push(g);
      total += g.attributes.position.count;
    }
    const pos = new Float32Array(total * 3);
    const nor = hasNormal ? new Float32Array(total * 3) : null;
    const uv = hasUV ? new Float32Array(total * 2) : null;
    let o = 0;
    for (const g of prepared) {
      const p = g.attributes.position.array;
      pos.set(p, o * 3);
      if (nor && g.attributes.normal) nor.set(g.attributes.normal.array, o * 3);
      if (uv && g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
      o += g.attributes.position.count;
      g.dispose();
    }
    for (const p of parts) { /* original geos are cached/shared, keep them */ }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (nor) out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (!nor) out.computeVertexNormals();
    out.computeBoundingSphere();
    out.computeBoundingBox();
    return out;
  }

  /* merge arbitrary geometries already in world space */
  function mergeGeometries(list) {
    return mergeParts(list.map(g => ({ g: g, m: new THREE.Matrix4() })));
  }

  NR.props = {
    mat: mat, materials: materials, disposeMaterials: disposeMaterials, refreshMaterials: refreshMaterials,
    box: box, buildingGeo: buildingGeo, treeGeo: treeGeo, treeFarGeo: treeFarGeo, rockGeo: rockGeo,
    lampGeo: lampGeo, platformGeo: platformGeo, carGeo: carGeo, pedGeo: pedGeo,
    crateGeo: crateGeo, barrierGeo: barrierGeo, benchGeo: benchGeo,
    planterGeo: planterGeo, kioskGeo: kioskGeo, busStopGeo: busStopGeo,
    pyramidGeo: pyramidGeo, wheelGeo: wheelGeo, pillarGeo: pillarGeo, obeliskGeo: obeliskGeo,
    palmTrunkGeo: palmTrunkGeo, palmTopGeo: palmTopGeo, crystalGeo: crystalGeo,
    craneGeo: craneGeo, ruinArchGeo: ruinArchGeo, boothGeo: boothGeo,
    mergeParts: mergeParts, mergeGeometries: mergeGeometries
  };
})();

/* ==== src/world/chunk.js ==== */
/* NO RULES — world/chunk.js
   One streamed cell of the world: terrain mesh, merged buildings, instanced
   trees/rocks/lamps, HLOD proxy, colliders. Built from worker layout data,
   disposed completely when the player leaves. */
(function () {
  'use strict';
  const NR = (window.NR = window.NR || {});
  const U = NR.util;
  const P = () => NR.props;

  const SURFACE_COLORS = {
    asphalt: new THREE.Color(0x6a7079), concrete: new THREE.Color(0xd6dbe1),
    concreteDark: new THREE.Color(0x8b929b), sand: new THREE.Color(0xe8d3a4),
    rock: new THREE.Color(0xb0a493), grass: new THREE.Color(0x7fae63), dirt: new THREE.Color(0xa08a63)
  };

  class Chunk {
    constructor(world, cx, cz, size) {
      this.world = world; this.cx = cx; this.cz = cz; this.size = size;
      this.group = new THREE.Group();
      this.group.name = 'chunk_' + cx + '_' + cz;
      this.built = false; this.disposed = false;
      this.colliders = [];
      this.lodMeshes = [];      // {near, far, radius}
      this.farProxy = null;
      this.visible = true; this.occluded = false; this._occTimer = 0;
      this.center = new THREE.Vector3(cx * size + size / 2, 0, cz * size + size / 2);
      this.bounds = new THREE.Box3();
      this.terrain = null;
      this.stats = { triangles: 0, draws: 0 };
    }

    /* ---------- terrain ---------- */
    buildTerrain(segments) {
      const size = this.size, cx = this.cx, cz = this.cz;
      const geo = new THREE.PlaneGeometry(size, size, segments, segments);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      const colors = new Float32Array(pos.count * 3);
      const ox = cx * size + size / 2, oz = cz * size + size / 2;
      const c = new THREE.Color();
      let minY = 1e9, maxY = -1e9;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) + ox, z = pos.getZ(i) + oz;
        const h = NR.regions.heightAt(x, z);
        pos.setY(i, h);
        minY = Math.min(minY, h); maxY = Math.max(maxY, h);
        const slope = 0; // filled below
        c.setHex(0x777777);
        colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
      }
      // second pass: surface colour by slope (needs neighbour heights)
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) + ox, z = pos.getZ(i) + oz;
        const h = pos.getY(i);
        const hx = NR.regions.heightAt(x + 3, z), hz = NR.regions.heightAt(x, z + 3);
        const slope = Math.min(1, (Math.abs(hx - h) + Math.abs(hz - h)) / 6);
        const key = NR.regions.surfaceAt(x, z, h, slope);
        const col = SURFACE_COLORS[key] || SURFACE_COLORS.dirt;
        // the surface texture carries the albedo, so the vertex colour is a
        // light tint (normalised to 1.0) plus per-vertex variation
        const m = Math.max(col.r, col.g, col.b) || 1;
        const shade = 0.86 + U.hash2(i, 7) * 0.28;
        colors[i * 3] = (col.r / m) * shade; colors[i * 3 + 1] = (col.g / m) * shade; colors[i * 3 + 2] = (col.b / m) * shade;
      }
      geo.translate(ox, 0, oz);
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const regionId = NR.regions.regionAt(ox, oz).id;
      const texName = regionId === 'zero-center' ? 'asphalt' : regionId === 'lost-dunes' ? 'sand'
        : regionId === 'skyland' ? 'grass' : regionId === 'under-zero' ? 'rock' : 'sand';
      const map = NR.textures.get(texName).clone();
      map.needsUpdate = true;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(size / 9, size / 9);
      // per-chunk UV offset so the ground texture does not line up across chunks
      map.offset.set(((this.cx * 37) % 11) / 11, ((this.cz * 53) % 13) / 13);
      const matParams = { vertexColors: true, map: map };
      const mat = (NR.quality.profile().lightQuality >= 1)
        ? new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.95, metalness: 0.02 }, matParams))
        : new THREE.MeshLambertMaterial(matParams);
      this._ownMap = map;
      this.terrain = new THREE.Mesh(geo, mat);
      this.terrain.receiveShadow = true;
      this.terrain.name = 'terrain';
      this.group.add(this.terrain);
      this.terrainMinY = minY; this.terrainMaxY = maxY;
      return this.terrain;
    }

    /* ---------- full build from layout ---------- */
    build(layout, profile) {
      if (this.built) return;
      const density = profile.density;
      const seg = profile.name === 'LOW' ? 8 : profile.name === 'MEDIUM' ? 12 : profile.name === 'HIGH' ? 18 : 24;
      this.buildTerrain(seg);

      const ox = this.cx * this.size, oz = this.cz * this.size;
      const groundAt = (lx, lz) => NR.regions.heightAt(ox + lx, oz + lz);

      /* ---- buildings (merged, with hollow interiors) ---- */
      const facadeParts = { concrete: [], brick: [], glass: [], stone: [], trim: [], awning: [], sign: [] };
      const interiorParts = [], farParts = [], windowParts = [], bandParts = [];
      const matKeyFor = (type) => type === 'tower' ? 'glass' : type === 'shop' ? 'brick' : type === 'ruin' ? 'stone' : 'concrete';
      for (const b of layout.buildings) {
        const gx = ox + b.x, gz = oz + b.z;
        const gy = groundAt(b.x, b.z);
        const m = new THREE.Matrix4();
        const rot = new THREE.Matrix4().makeRotationY(b.rot);
        if (b.interior) {
          // hollow shell: floor + four walls with a door gap on +Z
          const t = 0.6;
          const wallH = Math.min(b.h, 6);
          interiorParts.push({ g: P().box(b.w, 0.4, b.d), m: new THREE.Matrix4().makeTranslation(gx, gy + 0.2, gz) });
          interiorParts.push({ g: P().box(b.w, wallH, t), m: new THREE.Matrix4().makeTranslation(gx, gy + wallH / 2, gz - b.d / 2) });
          interiorParts.push({ g: P().box(t, wallH, b.d), m: new THREE.Matrix4().makeTranslation(gx - b.w / 2, gy + wallH / 2, gz) });
          interiorParts.push({ g: P().box(t, wallH, b.d), m: new THREE.Matrix4().makeTranslation(gx + b.w / 2, gy + wallH / 2, gz) });
          // front wall split around the doorway
          const doorW = 2.4;
          const sideW = (b.w - doorW) / 2;
          interiorParts.push({ g: P().box(sideW, wallH, t), m: new THREE.Matrix4().makeTranslation(gx - b.w / 2 + sideW / 2, gy + wallH / 2, gz + b.d / 2) });
          interiorParts.push({ g: P().box(sideW, wallH, t), m: new THREE.Matrix4().makeTranslation(gx + b.w / 2 - sideW / 2, gy + wallH / 2, gz + b.d / 2) });
          interiorParts.push({ g: P().box(doorW, wallH - 2.6, t), m: new THREE.Matrix4().makeTranslation(gx, gy + 2.6 + (wallH - 2.6) / 2, gz + b.d / 2) });
          if (b.h > wallH) facadeParts[matKeyFor(b.type)].push({ g: P().buildingGeo(b.type, b.w, b.h - wallH, b.d), m: rot.clone().setPosition(gx, gy + wallH, gz) });
          // colliders per wall
          this._addBox(gx, gz, b.w, b.d, gy - 1, gy + wallH, { minX: gx - b.w / 2, maxX: gx + b.w / 2, minZ: gz - b.d / 2, maxZ: gz + b.d / 2 }, 'walls');
          // interior is walkable: keep a solid collider only for the walls ring
          this._addWallColliders(gx, gz, b.w, b.d, gy, wallH);
        } else {
          facadeParts[matKeyFor(b.type)].push({ g: P().buildingGeo(b.type, b.w, b.h, b.d), m: rot.clone().setPosition(gx, gy, gz) });
          this._addBox(gx, gz, b.w, b.d, gy - 2, gy + b.h, null, 'building');
          if (b.h > 5) {
            // plinth at the base and a cornice at the roof line give the box real depth
            facadeParts.trim.push({ g: P().box(b.w + 0.5, 1.1, b.d + 0.5), m: new THREE.Matrix4().makeTranslation(gx, gy + 0.55, gz) });
            facadeParts.trim.push({ g: P().box(b.w + 0.7, 0.45, b.d + 0.7), m: new THREE.Matrix4().makeTranslation(gx, gy + b.h - 0.22, gz) });
            // ground-floor shopfront glazing, awning and a lit sign on the two long faces
            if (b.type !== 'tower' && b.h > 6) {
              const glass = P().box(b.w * 0.86, 2.4, 0.12);
              facadeParts.glass.push({ g: glass, m: new THREE.Matrix4().makeTranslation(gx, gy + 1.9, gz + b.d / 2 + 0.06) });
              facadeParts.glass.push({ g: glass, m: new THREE.Matrix4().makeTranslation(gx, gy + 1.9, gz - b.d / 2 - 0.06) });
              if (b.type === 'shop' || b.h < 14) {
                const awn = P().box(b.w * 0.9, 0.22, 1.5);
                facadeParts.awning.push({ g: awn, m: new THREE.Matrix4().makeTranslation(gx, gy + 3.35, gz + b.d / 2 + 0.75) });
                facadeParts.awning.push({ g: awn, m: new THREE.Matrix4().makeTranslation(gx, gy + 3.35, gz - b.d / 2 - 0.75) });
                const sign = P().box(1.5, 0.7, 0.18);
                facadeParts.sign.push({ g: sign, m: new THREE.Matrix4().makeTranslation(gx, gy + 3.95, gz + b.d / 2 + 0.16) });
                facadeParts.sign.push({ g: sign, m: new THREE.Matrix4().makeTranslation(gx, gy + 3.95, gz - b.d / 2 - 0.16) });
              }
            }
          }
        }
        // lit horizontal window bands on towers: reads as office floors from a distance
        if (b.type === 'tower' && profile.name !== 'LOW') {
          const bands = Math.min(14, Math.floor(b.h / 4.2));
          const ledge = P().box(b.w + 0.34, 0.14, b.d + 0.34);
          for (let f = 1; f <= bands; f++) {
            const by = gy + f * 4.2;
            // a dark floor rim so the tower reads as stacked floors up close
            facadeParts.trim.push({ g: ledge, m: new THREE.Matrix4().makeTranslation(gx, by - 0.32, gz) });
            // not every floor is lit: leave some bands dark per building
            if (U.hash2(b.seed + f * 41, 3) < 0.22) continue;
            bandParts.push([gx, by, gz + b.d / 2 + 0.07, 0, b.w * 0.92]);
            bandParts.push([gx, by, gz - b.d / 2 - 0.07, Math.PI, b.w * 0.92]);
            bandParts.push([gx + b.w / 2 + 0.07, by, gz, Math.PI / 2, b.d * 0.92]);
            bandParts.push([gx - b.w / 2 - 0.07, by, gz, -Math.PI / 2, b.d * 0.92]);
          }
        }
        // HLOD proxy box (one flat box per building)
        farParts.push({ g: P().box(b.w, b.h, b.d), m: new THREE.Matrix4().makeTranslation(gx, gy + b.h / 2, gz) });
        // windows: instanced quads on the +Z and -Z faces
        if (profile.name !== 'LOW' && b.h > 3.5) {
          const floors = Math.max(1, Math.min(18, Math.floor(b.h / 3.2)));
          const cols = Math.min(5, Math.max(1, Math.floor(b.w / 2.6)));
          const colsZ = Math.min(5, Math.max(1, Math.floor(b.d / 2.6)));
          for (let f = 1; f < floors; f++) {
            for (let cI = 0; cI < cols; cI++) {
              if (U.hash2(b.seed + f * 31, cI) < 0.28) continue;
              const wx = gx - b.w / 2 + (cI + 0.5) * (b.w / cols);
              const wy = gy + f * 3.2 + 1.4;
              windowParts.push([wx, wy, gz + b.d / 2 + 0.06, 0]);
              if (U.hash2(b.seed + f * 17, cI + 5) > 0.35) windowParts.push([wx, wy, gz - b.d / 2 - 0.06, Math.PI]);
              if (cI < colsZ) {
                const wz = gz - b.d / 2 + (cI + 0.5) * (b.d / colsZ);
                if (U.hash2(b.seed + f * 23, cI + 9) > 0.3) windowParts.push([gx + b.w / 2 + 0.06, wy, wz, Math.PI / 2]);
                if (U.hash2(b.seed + f * 29, cI + 13) > 0.3) windowParts.push([gx - b.w / 2 - 0.06, wy, wz, -Math.PI / 2]);
              }
            }
          }
        }
      }

      for (const key in facadeParts) {
        const parts = facadeParts[key];
        if (!parts.length) continue;
        const geo = P().mergeParts(parts);
        const mesh = new THREE.Mesh(geo, P().mat(key === 'glass' ? 'glassDark' : key === 'brick' ? 'brick' : key === 'stone' ? 'rock' : key === 'trim' ? 'concreteDark' : key === 'awning' ? 'paint' : key === 'sign' ? 'neon' : 'concrete'));
        mesh.castShadow = profile.shadow.enabled; mesh.receiveShadow = true;
        mesh.name = 'buildings';
        this.group.add(mesh);
        this._own(geo);
      }
      if (interiorParts.length) {
        const geo = P().mergeParts(interiorParts);
        const mesh = new THREE.Mesh(geo, P().mat('brick'));
        mesh.castShadow = profile.shadow.enabled; mesh.receiveShadow = true;
        mesh.name = 'interiors';
        this.group.add(mesh);
        this._own(geo);
      }
      if (farParts.length) {
        const geo = P().mergeParts(farParts);
        this.farProxy = new THREE.Mesh(geo, P().mat('concreteDark'));
        this.farProxy.name = 'hlod';
        this.farProxy.visible = false;
        this.group.add(this.farProxy);
        this._own(geo);
      }
      if (windowParts.length) {
        const quad = new THREE.PlaneGeometry(1.1, 1.6);
        const inst = new THREE.InstancedMesh(quad, P().mat('windows'), windowParts.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
        for (let i = 0; i < windowParts.length; i++) {
          const w = windowParts[i];
          q.setFromEuler(new THREE.Euler(0, w[3], 0));
          v.set(w[0], w[1], w[2]);
          m4.compose(v, q, s);
          inst.setMatrixAt(i, m4);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.name = 'windows';
        inst.frustumCulled = true;
        this.group.add(inst);
        this._own(quad);
      }

      /* ---- lit window bands on towers ---- */
      if (bandParts.length) {
        const quad = new THREE.PlaneGeometry(1, 0.34);
        const bandMat = new THREE.MeshBasicMaterial({ color: 0xffe0a8, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
        const inst = new THREE.InstancedMesh(quad, bandMat, bandParts.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        for (let i = 0; i < bandParts.length; i++) {
          const bd = bandParts[i];
          v.set(bd[0], bd[1], bd[2]);
          sc.set(bd[4], 1, 1);
          q.setFromEuler(new THREE.Euler(0, bd[3], 0));
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.name = 'bands';
        this.group.add(inst);
        this._own(quad);
        this._bandMat = bandMat;
      }

      /* ---- park blocks ---- */
      if (layout.parks && layout.parks.length) {
        const parts = [];
        for (const pk of layout.parks) {
          const gy = groundAt(pk.x, pk.z);
          const pg = new THREE.PlaneGeometry(pk.w, pk.d);
          pg.rotateX(-Math.PI / 2);
          pg.translate(ox + pk.x, gy + 0.14, oz + pk.z);
          parts.push({ g: pg, m: new THREE.Matrix4() });
        }
        const geo = P().mergeParts(parts);
        const mesh = new THREE.Mesh(geo, P().mat('grass'));
        mesh.name = 'parks'; mesh.receiveShadow = true;
        this.group.add(mesh);
        this._own(geo);
      }

      /* ---- rooftop clutter ---- */
      if (layout.roofs && layout.roofs.length) {
        const parts = [];
        for (const r of layout.roofs) {
          const gy = groundAt(r.x, r.z);
          if (r.type === 'antenna') {
            const hgt = 2.4 + r.s * 4;
            parts.push({ g: new THREE.CylinderGeometry(0.07, 0.09, hgt, 5), m: new THREE.Matrix4().makeTranslation(ox + r.x, gy + r.h + hgt / 2, oz + r.z) });
          } else {
            parts.push({ g: P().box(1.3 + r.s, 0.9, 1.3 + r.s), m: new THREE.Matrix4().makeTranslation(ox + r.x, gy + r.h + 0.45, oz + r.z) });
          }
        }
        const geo = P().mergeParts(parts);
        const mesh = new THREE.Mesh(geo, P().mat('metal'));
        mesh.name = 'roofs'; mesh.castShadow = profile.shadow.enabled;
        this.group.add(mesh);
        this._own(geo);
      }

      /* ---- shop fronts and neon signs (unlit, per-instance colour) ---- */
      if (layout.signs && layout.signs.length) {
        const quad = new THREE.PlaneGeometry(1, 1);
        const signMat = new THREE.MeshBasicMaterial({ color: 0x9a9a9a, side: THREE.DoubleSide });
        const inst = new THREE.InstancedMesh(quad, signMat, layout.signs.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        const col = new THREE.Color();
        for (let i = 0; i < layout.signs.length; i++) {
          const sg = layout.signs[i];
          const gy = groundAt(sg.x, sg.z);
          v.set(ox + sg.x, gy + sg.y, oz + sg.z);
          sc.set(sg.w, sg.h, 1);
          q.setFromEuler(new THREE.Euler(0, sg.rot || 0, 0));
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
          inst.setColorAt(i, col.setHex(sg.color));
        }
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.name = 'signs';
        this.group.add(inst);
        this._own(quad);
        this._signMat = signMat;
      }

      /* ---- trees (instanced near + far LOD) ---- */
      if (layout.trees.length) {
        const near = new THREE.InstancedMesh(P().treeGeo('round'), P().mat('leaf'), layout.trees.length);
        const far = new THREE.InstancedMesh(P().treeFarGeo(), P().mat('leafPine'), layout.trees.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        for (let i = 0; i < layout.trees.length; i++) {
          const t = layout.trees[i];
          const gy = t.onPlatform !== undefined ? t.onPlatform : groundAt(t.x, t.z);
          v.set(ox + t.x, gy, oz + t.z);
          sc.set(t.s, t.s, t.s);
          q.setFromEuler(new THREE.Euler(0, U.hash2(i, 3) * 6.28, 0));
          m4.compose(v, q, sc);
          near.setMatrixAt(i, m4); far.setMatrixAt(i, m4);
          if (t.s > 1.4) this._addBox(ox + t.x, oz + t.z, 1.2, 1.2, gy - 1, gy + 3 * t.s, null, 'tree');
        }
        near.instanceMatrix.needsUpdate = true; far.instanceMatrix.needsUpdate = true;
        near.castShadow = profile.shadow.enabled; far.castShadow = false;
        near.name = 'trees_near'; far.name = 'trees_far';
        far.visible = false;
        this.group.add(near); this.group.add(far);
        this.lodMeshes.push({ near: near, far: far, radius: 150 });
        this._own(near.geometry); this._own(far.geometry);
      }

      /* ---- rocks ---- */
      if (layout.rocks.length) {
        const inst = new THREE.InstancedMesh(P().rockGeo(), P().mat('rock'), layout.rocks.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        for (let i = 0; i < layout.rocks.length; i++) {
          const r = layout.rocks[i];
          const gy = groundAt(r.x, r.z);
          v.set(ox + r.x, gy + r.s * 0.35, oz + r.z);
          sc.set(r.s, r.s * 0.8, r.s);
          q.setFromEuler(new THREE.Euler(0, r.ry, 0));
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
          if (r.s > 1.3) this._addBox(ox + r.x, oz + r.z, r.s * 1.6, r.s * 1.6, gy - 1, gy + r.s * 0.9, null, 'rock');
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.castShadow = profile.shadow.enabled; inst.receiveShadow = true;
        inst.name = 'rocks';
        this.group.add(inst);
        this._own(inst.geometry);
      }

      /* ---- lamps ---- */
      if (layout.lamps.length) {
        const inst = new THREE.InstancedMesh(P().lampGeo(), P().mat('metal'), layout.lamps.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
        for (let i = 0; i < layout.lamps.length; i++) {
          const l = layout.lamps[i];
          v.set(ox + l.x, groundAt(l.x, l.z), oz + l.z);
          q.setFromEuler(new THREE.Euler(0, U.hash2(i, 11) * 6.28, 0));
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.name = 'lamps';
        this.group.add(inst);
        this._own(inst.geometry);
      }

      /* ---- street props ---- */
      if (layout.props.length) {
        const byType = { crate: [], barrier: [], bench: [], planter: [], kiosk: [], busstop: [], pyramid: [], wheel: [], pillar: [], obelisk: [], palmTrunk: [], palmTop: [], crystal: [], crane: [], ruinArch: [], booth: [] };
        for (const p of layout.props) (byType[p.type] || byType.crate).push(p);
        for (const key in byType) {
          const arr = byType[key];
          if (!arr.length) continue;
          const geo = key === 'crate' ? P().crateGeo() : key === 'barrier' ? P().barrierGeo()
            : key === 'bench' ? P().benchGeo() : key === 'planter' ? P().planterGeo()
            : key === 'kiosk' ? P().kioskGeo() : key === 'busstop' ? P().busStopGeo()
            : key === 'pyramid' ? P().pyramidGeo() : key === 'wheel' ? P().wheelGeo()
            : key === 'pillar' ? P().pillarGeo() : key === 'obelisk' ? P().obeliskGeo()
            : key === 'palmTrunk' ? P().palmTrunkGeo() : key === 'palmTop' ? P().palmTopGeo()
            : key === 'crystal' ? P().crystalGeo() : key === 'crane' ? P().craneGeo()
            : key === 'ruinArch' ? P().ruinArchGeo() : P().boothGeo();
          const matKey = key === 'crate' || key === 'bench' ? 'wood' : key === 'planter' ? 'grass'
            : key === 'kiosk' ? 'tile' : key === 'pyramid' ? 'sand' : key === 'pillar' || key === 'obelisk' || key === 'ruinArch' ? 'rock'
            : key === 'wheel' || key === 'crane' ? 'paint' : key === 'palmTrunk' ? 'trunk'
            : key === 'palmTop' ? 'leaf' : key === 'crystal' ? 'crystal' : key === 'booth' ? 'paint' : 'metal';
          const inst = new THREE.InstancedMesh(geo, P().mat(matKey), arr.length);
          const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
          for (let i = 0; i < arr.length; i++) {
            const p = arr[i];
            const gy = groundAt(p.x, p.z);
            v.set(ox + p.x, gy + (p.y || 0) * (p.s || 1), oz + p.z);
            q.setFromEuler(new THREE.Euler(0, p.rot, 0));
            const ps = p.s || 1; sc.set(ps, ps, ps);
            m4.compose(v, q, sc);
            inst.setMatrixAt(i, m4);
            if (key === 'crate') this._addBox(ox + p.x, oz + p.z, 1, 1, gy - 0.5, gy + 1, null, 'prop');
            if (key === 'kiosk') this._addBox(ox + p.x, oz + p.z, 2.6, 2.0, gy - 1, gy + 2.4, null, 'prop');
            if (key === 'planter') this._addBox(ox + p.x, oz + p.z, 1.5, 1.5, gy - 1, gy + 0.9, null, 'prop');
            if (key === 'pyramid') { const w = ps * 30; this._addBox(ox + p.x, oz + p.z, w, w, gy - 2, gy + ps * 24, null, 'prop'); }
            if (key === 'wheel') this._addBox(ox + p.x, oz + p.z, 30, 10, gy - 1, gy + 22, null, 'prop');
            if (key === 'pillar') this._addBox(ox + p.x, oz + p.z, 2.6, 2.6, gy - 1, gy + 12, null, 'prop');
            if (key === 'obelisk') this._addBox(ox + p.x, oz + p.z, 6, 6, gy - 1, gy + 26, null, 'prop');
            if (key === 'palmTrunk') this._addBox(ox + p.x, oz + p.z, 0.9, 0.9, gy - 1, gy + 5.6 * ps, null, 'prop');
            if (key === 'crystal') this._addBox(ox + p.x, oz + p.z, 2.4 * ps, 2.4 * ps, gy - 1, gy + 4 * ps, null, 'prop');
            if (key === 'crane') this._addBox(ox + p.x, oz + p.z, 2.6, 2.6, gy - 1, gy + 34, null, 'prop');
            if (key === 'ruinArch') this._addBox(ox + p.x, oz + p.z, 7.2, 1.8, gy - 1, gy + 9, null, 'prop');
            if (key === 'booth') this._addBox(ox + p.x, oz + p.z, 3.2, 3.2, gy - 1, gy + 3.4, null, 'prop');
          }
          inst.instanceMatrix.needsUpdate = true;
          inst.name = 'props_' + key;
          inst.castShadow = profile.shadow.enabled;
          this.group.add(inst);
          this._own(geo);
        }
      }

      /* ---- parked cars: layout.cars was generated but never drawn ---- */
      if (layout.cars && layout.cars.length) {
        const groups = { car: [], van: [] };
        for (const c of layout.cars) (groups[c.type] === undefined ? groups.car : groups[c.type]).push(c);
        const palette = [0xdd3322, 0x2f6df6, 0xf0c020, 0x22b07a, 0xe8e8ee, 0x8b3bd6];
        const pbr = profile.lightQuality >= 1;
        for (const key in groups) {
          const arr = groups[key];
          if (!arr.length) continue;
          const geo = key === 'van' ? P().carGeo('van') : P().carGeo('car');
          const mat = pbr
            ? new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.3 })
            : new THREE.MeshLambertMaterial({ color: 0xffffff });
          const inst = new THREE.InstancedMesh(geo, mat, arr.length);
          const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
          const col = new THREE.Color();
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i];
            const gy = groundAt(c.x, c.z);
            v.set(ox + c.x, gy + 0.1, oz + c.z);
            q.setFromEuler(new THREE.Euler(0, c.rot, 0));
            m4.compose(v, q, sc);
            inst.setMatrixAt(i, m4);
            col.setHex(palette[Math.floor(U.hash2(c.x | 0, c.z | 0) * palette.length) % palette.length]);
            inst.setColorAt(i, col);
            const along = Math.abs(Math.sin(c.rot)) > 0.5;
            this._addBox(ox + c.x, oz + c.z, along ? 4.4 : 2.1, along ? 2.1 : 4.4, gy - 0.5, gy + 1.6, null, 'prop');
          }
          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          inst.name = 'parked_' + key;
          inst.castShadow = profile.shadow.enabled;
          this.group.add(inst);
          this._own(geo);
        }
      }

      /* ---- sky islands / ride platforms ---- */
      if (layout.platforms.length) {
        const inst = new THREE.InstancedMesh(P().platformGeo(), P().mat('grass'), layout.platforms.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        for (let i = 0; i < layout.platforms.length; i++) {
          const p = layout.platforms[i];
          v.set(ox + p.x, p.y, oz + p.z);
          sc.set(p.r, 1, p.r);
          q.setFromEuler(new THREE.Euler(0, U.hash2(i, 19) * 6.28, 0));
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
          this._addBox(ox + p.x, oz + p.z, p.r * 1.6, p.r * 1.6, p.y - 2.4, p.y + 0.6, null, 'platform');
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.name = 'platforms';
        inst.receiveShadow = true; inst.castShadow = profile.shadow.enabled;
        this.group.add(inst);
        this._own(inst.geometry);
      }

      /* ---- jump pads ---- */
      if (layout.pads.length) {
        const geo = new THREE.CylinderGeometry(1, 1, 0.25, 12);
        const inst = new THREE.InstancedMesh(geo, P().mat('glow', { color: 0x37f2d0 }), layout.pads.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
        for (let i = 0; i < layout.pads.length; i++) {
          const p = layout.pads[i];
          v.set(ox + p.x, p.y, oz + p.z);
          sc.set(p.r, 1, p.r);
          m4.compose(v, q, sc);
          inst.setMatrixAt(i, m4);
          this.world.jumpPads.push({ x: ox + p.x, y: p.y, z: oz + p.z, r: p.r });
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.name = 'pads';
        this.group.add(inst);
        this._own(geo);
      }

      /* ---- roads: 40m grid, terrain-following strips, kerbs + dashes ---- */
      if (layout.roads.length) {
        const verts = [], uvs = [], idx = [];
        let vi = 0;
        const quad = (ax, az, bx, bz, lift) => {
          const pts = [[ax, az], [bx, az], [bx, bz], [ax, bz]];
          for (const q of pts) {
            const gx = ox + q[0], gz = oz + q[1];
            verts.push(gx, NR.regions.heightAt(gx, gz) + lift, gz);
            uvs.push(gx / 8, gz / 8);
          }
          idx.push(vi, vi + 2, vi + 1, vi, vi + 3, vi + 2);
          vi += 4;
        };
        for (const r of layout.roads) {
          const alongX = r.rot === 0;
          const hw = r.w / 2, half = r.len / 2;
          const steps = Math.max(2, Math.floor(r.len / 6));
          for (let s = 0; s < steps; s++) {
            const t0 = -half + (s / steps) * r.len, t1 = -half + ((s + 1) / steps) * r.len;
            if (alongX) quad(r.x + t0, r.z - hw, r.x + t1, r.z + hw, 0.08);
            else quad(r.x - hw, r.z + t0, r.x + hw, r.z + t1, 0.08);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, P().mat('asphalt'));
        mesh.name = 'roads'; mesh.receiveShadow = true;
        this.group.add(mesh);
        this._own(geo);

        /* kerbs / pavements either side of every road, plus centre dashes */
        const walkVerts = [], walkUvs = [], walkIdx = [], markVerts = [], markIdx = [];
        let wvi = 0, mvi = 0;
        const pushWalk = (ax, az, bx, bz) => {
          const pts = [[ax, az], [bx, az], [bx, bz], [ax, bz]];
          for (const q of pts) {
            const gx = ox + q[0], gz = oz + q[1];
            walkVerts.push(gx, NR.regions.heightAt(gx, gz) + 0.16, gz);
            // paving tiles are ~2.4 m; UVs come from world position so the
            // grid stays continuous across chunk seams instead of restarting
            walkUvs.push(gx / 2.4, gz / 2.4);
          }
          walkIdx.push(wvi, wvi + 2, wvi + 1, wvi, wvi + 3, wvi + 2);
          wvi += 4;
        };
        const pushMark = (ax, az, bx, bz) => {
          const pts = [[ax, az], [bx, az], [bx, bz], [ax, bz]];
          for (const q of pts) {
            const gx = ox + q[0], gz = oz + q[1];
            markVerts.push(gx, NR.regions.heightAt(gx, gz) + 0.14, gz);
          }
          markIdx.push(mvi, mvi + 2, mvi + 1, mvi, mvi + 3, mvi + 2);
          mvi += 4;
        };
        for (const r of layout.roads) {
          const alongX = r.rot === 0;
          const hw = r.w / 2, half = r.len / 2;
          for (const side of [-1, 1]) {
            const o0 = side * (hw + 0.2), o1 = side * (hw + 2.6);
            if (alongX) pushWalk(r.x - half, r.z + o0, r.x + half, r.z + o1);
            else pushWalk(r.x + o0, r.z - half, r.x + o1, r.z + half);
          }
          // zebra crossings where this road meets the perpendicular streets
          const csz = this.size;
          // crossings sit where the perpendicular street crosses this road
          const cbase = alongX ? ox : oz;
          const g0 = Math.floor(cbase / 40) * 40;
          for (let g = g0; g <= cbase + csz + 40; g += 40) {
            const gl = g - cbase;
            for (const side of [-1, 1]) {
              for (let k = 0; k < 4; k++) {
                const c0 = gl + side * (hw + 1.8 + k * 1.15);
                if (c0 < -4 || c0 > csz + 4) continue;
                if (alongX) pushMark(c0, r.z - hw + 0.5, c0 + 0.6, r.z + hw - 0.5);
                else pushMark(r.x - hw + 0.5, c0, r.x + hw - 0.5, c0 + 0.6);
              }
            }
          }
          const dashLen = 3.2, gap = 4.6, w = 0.18;
          for (let d = -half + 2; d < half - dashLen; d += dashLen + gap) {
            if (alongX) pushMark(r.x + d, r.z - w, r.x + d + dashLen, r.z + w);
            else pushMark(r.x - w, r.z + d, r.x + w, r.z + d + dashLen);
          }
        }
        if (walkIdx.length) {
          const wgeo = new THREE.BufferGeometry();
          wgeo.setAttribute('position', new THREE.Float32BufferAttribute(walkVerts, 3));
          wgeo.setAttribute('uv', new THREE.Float32BufferAttribute(walkUvs, 2));
          wgeo.setIndex(walkIdx);
          wgeo.computeVertexNormals();
          const wmesh = new THREE.Mesh(wgeo, P().mat('sidewalk'));
          wmesh.name = 'sidewalks'; wmesh.receiveShadow = true;
          this.group.add(wmesh);
          this._own(wgeo);
        }
        if (markIdx.length) {
          const mgeo = new THREE.BufferGeometry();
          mgeo.setAttribute('position', new THREE.Float32BufferAttribute(markVerts, 3));
          mgeo.setIndex(markIdx);
          mgeo.computeVertexNormals();
          const mmesh = new THREE.Mesh(mgeo, P().mat('marking'));
          mmesh.name = 'markings';
          this.group.add(mmesh);
          this._own(mgeo);
        }
      }

      /* ---- neon point lights (quality gated, capped) ---- */
      this.lights = [];
      if (profile.lightQuality >= 2 && layout.lights.length) {
        const n = Math.min(3, layout.lights.length);
        for (let i = 0; i < n; i++) {
          const l = layout.lights[i];
          const pl = new THREE.PointLight(l.color, l.intensity * 12, 40, 2);
          pl.position.set(ox + l.x, l.y, oz + l.z);
          this.group.add(pl);
          this.lights.push(pl);
        }
      }

      this.bounds.setFromObject(this.group);
      this.built = true;
      this.group.visible = this.visible;
      return this;
    }

    /* ---------- collider helpers ---------- */
    _addBox(gx, gz, w, d, y0, y1, _unused, kind) {
      const box = {
        minX: gx - w / 2, maxX: gx + w / 2, minZ: gz - d / 2, maxZ: gz + d / 2,
        minY: y0, maxY: y1, kind: kind || 'building', chunk: this
      };
      NR.spatial.world.insert(box);
      this.colliders.push(box);
      return box;
    }
    _addWallColliders(gx, gz, w, d, gy, wallH) {
      const t = 0.7;
      const boxes = [
        { minX: gx - w / 2, maxX: gx + w / 2, minZ: gz - d / 2 - t / 2, maxZ: gz - d / 2 + t / 2 },
        { minX: gx - w / 2 - t / 2, maxX: gx - w / 2 + t / 2, minZ: gz - d / 2, maxZ: gz + d / 2 },
        { minX: gx + w / 2 - t / 2, maxX: gx + w / 2 + t / 2, minZ: gz - d / 2, maxZ: gz + d / 2 }
      ];
      for (const b of boxes) {
        b.minY = gy - 1; b.maxY = gy + wallH; b.kind = 'wall'; b.chunk = this;
        NR.spatial.world.insert(b);
        this.colliders.push(b);
      }
    }
    _own(geometry) { (this._owned = this._owned || []).push(geometry); }

    /* ---------- per-frame LOD / culling ---------- */
    update(dt, camPos, frustum, viewDist, lodFar) {
      if (!this.built) return;
      const dist = this.center.distanceTo(camPos);
      this.distance = dist;
      // distance culling: whole chunk off when beyond the quality view distance
      const inRange = dist < viewDist + this.size;
      let vis = inRange;
      if (vis && frustum) vis = frustum.intersectsBox(this.bounds);
      if (vis && this.farProxy && dist > viewDist * 0.75) {
        // HLOD: beyond 75% of the view distance, swap detailed buildings for the proxy
        this.farProxy.visible = true;
        for (const m of this.group.children) {
          if (m.name === 'buildings' || m.name === 'interiors' || m.name === 'windows') m.visible = false;
        }
      } else if (this.farProxy) {
        this.farProxy.visible = false;
        for (const m of this.group.children) {
          if (m.name === 'buildings' || m.name === 'interiors' || m.name === 'windows') m.visible = true;
        }
      }
      // LOD meshes: near/far swap with hysteresis
      for (const lod of this.lodMeshes) {
        const nearOn = dist < lod.radius;
        lod.near.visible = nearOn;
        lod.far.visible = !nearOn;
      }
      this.group.visible = vis;
      this.visible = vis;
    }

    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      for (const c of this.colliders) NR.spatial.world.remove(c);
      this.colliders.length = 0;
      for (const g of (this._owned || [])) g.dispose();
      if (this._ownMap) { this._ownMap.dispose(); this._ownMap = null; }
      if (this._signMat) { this._signMat.dispose(); this._signMat = null; }
      if (this._bandMat) { this._bandMat.dispose(); this._bandMat = null; }
      this._owned = [];
      this.group.traverse((o) => {
        if (o.isInstancedMesh) o.dispose();
        if (o.material && o.material.dispose && o.material.userData && o.material.userData.owned) o.material.dispose();
      });
      if (this.group.parent) this.group.parent.remove(this.group);
      this.built = false;
      this.lodMeshes.length = 0;
    }
  }

  NR.Chunk = Chunk;
})();
