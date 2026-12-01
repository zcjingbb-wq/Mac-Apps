import * as THREE from './vendor/three.module.js';

export const BASE_BLOCKS = [
  { id: 'turf', name: '草甸', color: '#85a14c', pattern: 'speckle' },
  { id: 'basalt', name: '玄岩', color: '#737e78', pattern: 'stone' },
  { id: 'timber', name: '杉木', color: '#7b5940', pattern: 'wood' },
  { id: 'plank', name: '木板', color: '#c99c65', pattern: 'planks' },
  { id: 'sand', name: '浅砂', color: '#d5bd84', pattern: 'speckle' },
  { id: 'leaf', name: '针叶', color: '#4d7842', pattern: 'leaf' },
  { id: 'glass', name: '青玻璃', color: '#8bc9bf', pattern: 'glass' },
  { id: 'lantern', name: '萤灯', color: '#f4bc69', pattern: 'glow', glow: true },
  { id: 'clay', name: '赤陶', color: '#b87553', pattern: 'stone' },
];

const TERRAIN_BLOCKS = [
  { id: 'soil', color: '#84634a', pattern: 'stone' },
  { id: 'slate', color: '#78837e', pattern: 'stone' },
  { id: 'gold-leaf', color: '#a89a47', pattern: 'leaf' },
  { id: 'deep-leaf', color: '#436c57', pattern: 'leaf' },
  { id: 'copper-leaf', color: '#bd8250', pattern: 'leaf' },
  { id: 'snow', color: '#d3e2d9', pattern: 'speckle' },
];

const PRESETS = {
  balanced: { sky: '#71b1ac', horizon: '#f0c99d', fog: '#abc0a9', sunColor: '#ffe0a4', ambientColor: '#c5e2ee', sunIntensity: 2.08, ambientIntensity: 1.52, shadows: true, sunAngle: 17 },
  cinematic: { sky: '#62a4af', horizon: '#ffd0a0', fog: '#bbc6b1', sunColor: '#ffce89', ambientColor: '#c4dfe9', sunIntensity: 2.58, ambientIntensity: 1.76, shadows: true, sunAngle: 13 },
  performance: { sky: '#7cb7b1', horizon: '#edd4a4', fog: '#b5c4aa', sunColor: '#fff0c5', ambientColor: '#d4e8ef', sunIntensity: 1.45, ambientIntensity: 1.72, shadows: false, sunAngle: 25 },
  moonlight: { sky: '#142238', horizon: '#4e657d', fog: '#52697c', sunColor: '#c0ddff', ambientColor: '#a9c7ef', sunIntensity: 0.72, ambientIntensity: 0.72, shadows: true, sunAngle: 19, night: true },
};

const RADIUS = 64;
const WIDTH = RADIUS * 2;
const MAX_Y = 57;
const WATER_Y = 6;
const CHUNK = 16;
const BLOCK_SIZE = 16;
const TILE_SIZE = 22;
const TILE_PAD = 3;
const PLAYER_RADIUS = 0.29;
const PLAYER_HEIGHT = 1.76;
const EYE_HEIGHT = 1.59;
const DEFAULT_SEED = 'amber-valley';
const AIR = 0;
const WATER = 1;
const MISSING = { id: '__missing', color: '#665869', pattern: 'missing' };

const DIRECTIONS = [
  { normal: [1, 0, 0], corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], shade: 0.94 },
  { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], shade: 0.84 },
  { normal: [0, 1, 0], corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], shade: 1 },
  { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], shade: 0.78 },
  { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], shade: 0.92 },
  { normal: [0, 0, -1], corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], shade: 0.84 },
];

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const lerp = (from, to, weight) => from + (to - from) * weight;
const ease = (value) => value * value * (3 - 2 * value);
const coordKey = (x, y, z) => [x, y, z].join(',');
const chunkKey = (x, z) => [Math.floor(x / CHUNK), Math.floor(z / CHUNK)].join(',');

function hashText(value) {
  let hash = 2166136261;
  for (const letter of value) {
    hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  }
  return hash >>> 0;
}

function randomAt(x, z, seed) {
  let hash = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ seed;
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function noise(x, z, size, seed) {
  const gx = Math.floor(x / size);
  const gz = Math.floor(z / size);
  const tx = ease(x / size - gx);
  const tz = ease(z / size - gz);
  return lerp(
    lerp(randomAt(gx, gz, seed), randomAt(gx + 1, gz, seed), tx),
    lerp(randomAt(gx, gz + 1, seed), randomAt(gx + 1, gz + 1, seed), tx),
    tz,
  );
}

function riverCenter(z, seed) {
  return 3 + 7 * Math.sin((z + 8) * 0.075) + 3 * Math.sin((z + 12) * 0.18) + (seed % 9 - 4) * 0.45;
}

function terrainHeight(x, z, seed) {
  const distance = Math.abs(x - riverCenter(z, seed));
  const bank = 4.2 + 2.2 * noise(x, z, 19, seed ^ 137);
  if (distance < bank) {
    return Math.floor(4.7 - 2.4 * (1 - distance / bank) + noise(x, z, 7, seed) * 1.35);
  }

  const hill = (cx, cz, width, depth, amplitude) => {
    const rx = (x - cx) / width;
    const rz = (z - cz) / depth;
    const footing = Math.max(0, 1 - Math.sqrt(rx * rx + rz * rz));
    return amplitude * Math.pow(footing, 0.82);
  };
  const bend = (seed % 11) - 5;
  const ridges = Math.max(
    hill(33 + bend * 0.5, -21, 28, 34, 25),
    hill(52, -43 - bend, 32, 35, 43),
    hill(18, -52 + bend, 20, 32, 31),
    hill(-27 + bend, -22, 33, 30, 28),
    hill(-42, -49, 36, 38, 39),
    hill(-32, 32, 29, 34, 18),
    hill(30, 27 + bend, 22, 24, 14),
  );
  const bankBlend = ease(clamp((distance - bank) / 10, 0, 1));
  const large = noise(x, z, 26, seed + 43) * 5;
  const small = noise(x, z, 7, seed + 921) * 4;
  const upland = 5.7 + large + small + ridges + (noise(x, z, 3, seed + 56) - 0.5) * 1.25;
  return clamp(Math.floor(lerp(5.2, upland, bankBlend)), 1, MAX_Y - 11);
}

function noiseColor(context, x, y, tile, seed) {
  const row = randomAt(0, y, seed);
  const pixel = randomAt(x, y, seed);
  const patch = noise(x, y, 4, seed);
  let light = 1 + (pixel - 0.5) * 0.15 + (patch - 0.5) * 0.20;

  switch (tile.pattern) {
    case 'wood':
      light = 0.75 + randomAt(x, 1, seed) * 0.45 + (pixel - 0.5) * 0.1;
      break;
    case 'rings': {
      const distance = Math.max(Math.abs(x - 7), Math.abs(y - 8));
      light += distance % 3 === 0 ? -0.21 : 0.08;
      break;
    }
    case 'planks':
      light = y % 5 === 0 || (x + Math.floor(y / 5) * 5) % 15 === 0 ? 0.65 : 0.91 + row * 0.17 + (pixel - 0.5) * 0.08;
      break;
    case 'stone':
      light += patch > 0.60 ? 0.12 : patch < 0.30 ? -0.12 : 0;
      break;
    case 'grass':
    case 'leaf':
      light = patch > 0.62 ? 1.20 : pixel < 0.17 ? 0.59 : 0.82 + patch * 0.24 + pixel * 0.08;
      break;
    case 'brick':
      light = y % 5 === 0 || (x + Math.floor(y / 5) * 4) % 8 === 0 ? 0.58 : 0.95 + row * 0.17 + (pixel - 0.5) * 0.06;
      break;
    case 'tiles':
      light = y % 5 === 0 || x % 5 === 0 ? 0.70 : 0.93 + patch * 0.26;
      break;
    case 'crystal':
      light = (x + y * 2) % 13 < 3 ? 1.26 : 0.72 + patch * 0.33;
      break;
    case 'stripes':
      light = x % 5 < 2 ? 0.68 + patch * 0.18 : 1.01 + pixel * 0.10;
      break;
    case 'checker':
      light = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? 0.73 : 1.12;
      break;
    case 'glass':
      light = x === 0 || x === 15 || y === 0 || y === 15 ? 1.17 : (x + y) % 11 === 1 ? 1.28 : 0.84;
      break;
    case 'glow':
      light = x < 2 || x > 13 || y < 2 || y > 13 ? 0.51 : (x % 5 === 0 ? 0.83 : 1.01 + patch * 0.19);
      break;
    case 'sand':
      light = 0.91 + pixel * 0.16 + (patch - 0.5) * 0.08;
      break;
    case 'plain':
      light = 0.98 + pixel * 0.04;
      break;
    case 'missing':
      light = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? 0.36 : 1.3;
      break;
    default:
      if (pixel > 0.90) light += 0.13;
  }

  let color = tile.channels;
  if (tile.pattern === 'turf-side') {
    const fringe = 3 + Math.round(randomAt(x, 19, seed) * 3);
    if (y <= fringe) light *= 0.89 + y * 0.009;
    else {
      color = [132, 99, 74];
      light *= 0.85 + patch * 0.30;
    }
  }
  context.fillStyle = 'rgb(' + color.map((channel) => clamp(Math.round(channel * light), 0, 255)).join(',') + ')';
}

function createAtlas(blocks) {
  const canvas = document.createElement('canvas');
  const columns = Math.ceil(Math.sqrt(blocks.size + 2));
  canvas.width = canvas.height = columns * TILE_SIZE;
  const context = canvas.getContext('2d');
  const tiles = new Map();

  const paint = (key, block) => {
    const index = tiles.size;
    const left = index % columns * TILE_SIZE;
    const top = Math.floor(index / columns) * TILE_SIZE;
    const seed = hashText(key);
    const channels = new THREE.Color(block.color).getRGB({}, THREE.SRGBColorSpace);
    const tile = { ...block, channels: [channels.r * 255, channels.g * 255, channels.b * 255] };
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        noiseColor(context, clamp(x - TILE_PAD, 0, BLOCK_SIZE - 1), clamp(y - TILE_PAD, 0, BLOCK_SIZE - 1), tile, seed);
        context.fillRect(left + x, top + y, 1, 1);
      }
    }
    tiles.set(key, [
      (left + TILE_PAD) / canvas.width,
      1 - (top + TILE_PAD + BLOCK_SIZE) / canvas.height,
      (left + TILE_PAD + BLOCK_SIZE) / canvas.width,
      1 - (top + TILE_PAD) / canvas.height,
    ]);
  };
  for (const [id, block] of blocks) paint(id, block);
  paint('turf-side', { color: '#8aa750', pattern: 'turf-side' });
  paint('timber-top', { color: '#ac895e', pattern: 'rings' });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  return { texture, tiles };
}

function createSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      sky: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      sunTint: { value: new THREE.Color() },
      sunDirection: { value: new THREE.Vector3() },
      night: { value: 0 },
    },
    vertexShader: `
      varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 sky;
      uniform vec3 horizon;
      uniform vec3 sunTint;
      uniform vec3 sunDirection;
      uniform float night;
      varying vec3 direction;

      float hash(vec2 cell) {
        return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
      }

      void main() {
        vec3 ray = normalize(direction);
        float height = max(0.0, ray.y);
        float layer = smoothstep(-0.06, 0.61, ray.y);
        vec3 color = mix(horizon, sky, pow(layer, 0.65));
        float gas = exp(-pow((height - 0.045) * 7.0, 2.0));
        color = mix(color, horizon * 1.10, gas * 0.19);

        float facing = max(0.0, dot(ray, sunDirection));
        float glow = pow(facing, 16.0) * (0.25 - night * 0.22) + pow(facing, 105.0) * (0.28 - night * 0.25);
        float disk = smoothstep(0.9990, 0.99912, facing);
        color += sunTint * (glow + disk * (1.48 - night * 0.50));

        vec2 stars = vec2(atan(ray.x, ray.z), ray.y) * vec2(165.0, 155.0);
        float grain = hash(floor(stars));
        if (grain > 0.991) {
          float point = 1.0 - smoothstep(0.09, 0.28, length(fract(stars) - 0.5));
          color += vec3(0.44, 0.61, 0.78) * point * night * layer;
        }
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(235, 40, 20), material);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  return sky;
}

function createWaterMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      time: { value: 0 },
      sunTint: { value: new THREE.Color() },
      sunDirection: { value: new THREE.Vector3() },
      fogTint: { value: new THREE.Color() },
      night: { value: 0 },
    },
    vertexShader: `
      varying vec3 waterPoint;
      void main() {
        waterPoint = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 sunTint;
      uniform vec3 sunDirection;
      uniform vec3 fogTint;
      uniform float night;
      varying vec3 waterPoint;

      void main() {
        vec2 pixel = floor(waterPoint.xz * 7.0) / 7.0;
        float wave = sin(pixel.y * 5.0 + sin(pixel.x * 1.20) * 1.5 - time * 0.9);
        float second = sin(pixel.y * 2.4 - pixel.x * 2.8 + time * 0.68);
        float crest = smoothstep(0.68, 1.72, wave * 0.9 + second * 0.88);
        vec3 view = normalize(cameraPosition - waterPoint);
        float fresnel = pow(clamp(1.0 - view.y, 0.0, 1.0), 3.6);
        vec3 water = mix(vec3(0.025, 0.33, 0.30), vec3(0.075, 0.58, 0.51), clamp(fresnel + crest * 0.20, 0.0, 1.0));
        float path = pow(max(0.0, dot(normalize(vec3(-view.x, view.y, -view.z)), sunDirection)), 16.0);
        water += sunTint * (fresnel * crest * 0.17 + path * (0.12 + crest * 0.55));
        water *= mix(1.0, 0.49, night);
        water = mix(water, fogTint, smoothstep(25.0, 115.0, distance(cameraPosition, waterPoint)) * 0.82);
        gl_FragColor = vec4(water, 0.83 + fresnel * 0.12);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function buildClouds(seed) {
  const group = new THREE.Group();
  const material = new THREE.MeshLambertMaterial({ color: '#f1dbc1' });
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  for (let cloud = 0; cloud < 18; cloud++) {
    const centerX = randomAt(cloud, 0, seed) * 205 - 105;
    const centerZ = randomAt(cloud, 2, seed) * 151 - 122;
    const centerY = 28 + randomAt(cloud, 1, seed) * 29;
    const length = 7 + randomAt(cloud, 5, seed) * 17;
    for (let tier = 0; tier < 3; tier++) {
      const body = new THREE.Mesh(geometry, material);
      body.position.set(centerX + tier * length * 0.25, centerY + (tier % 2) * 0.35, centerZ + tier * 1.2);
      body.scale.set(length * (1 - tier * 0.16), 0.28 + (tier % 2) * 0.35, 1.9 + randomAt(cloud, tier + 8, seed) * 3.1);
      group.add(body);
    }
  }
  return group;
}

function meshData() {
  return { vertices: [], normals: [], uvs: [], shades: [], indices: [] };
}

function addFace(data, direction, x, y, z, uv, shades, height = 1) {
  const index = data.vertices.length / 3;
  for (let cornerIndex = 0; cornerIndex < 4; cornerIndex++) {
    const corner = direction.corners[cornerIndex];
    data.vertices.push(x + corner[0], y + corner[1] * height, z + corner[2]);
    data.normals.push(...direction.normal);
    data.uvs.push(uv[cornerIndex === 1 || cornerIndex === 2 ? 2 : 0], uv[cornerIndex < 2 ? 1 : 3]);
    const shade = shades[cornerIndex];
    data.shades.push(shade, shade, shade);
  }
  if (shades[0] + shades[2] < shades[1] + shades[3]) {
    data.indices.push(index, index + 1, index + 3, index + 1, index + 2, index + 3);
  } else {
    data.indices.push(index, index + 1, index + 2, index, index + 2, index + 3);
  }
}

function buildMesh(data, material, casting) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.vertices, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.shades, 3));
  geometry.setIndex(data.indices);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = casting;
  mesh.castShadow = casting;
  return mesh;
}

export class VoxelGame {
  constructor(canvas, { onChange, onPosition, onAction } = {}) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.onPosition = onPosition;
    this.onAction = onAction;
    this.camera = new THREE.PerspectiveCamera(68, 1, 0.065, 280);
    this.camera.rotation.order = 'YXZ';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.17;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2('#abc0a9', 0.0085);
    this.sky = createSky();
    this.scene.add(this.sky);

    this.ambient = new THREE.HemisphereLight('#c5e2ee', '#8d8066', 1.52);
    this.sun = new THREE.DirectionalLight('#ffe0a4', 2.08);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = this.sun.shadow.camera.bottom = -49;
    this.sun.shadow.camera.right = this.sun.shadow.camera.top = 49;
    this.sun.shadow.camera.near = 2;
    this.sun.shadow.camera.far = 188;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.bias = -0.00008;
    this.sunDirection = new THREE.Vector3();
    this.scene.add(this.ambient, this.sun, this.sun.target);

    this.terrain = new THREE.Group();
    this.scene.add(this.terrain);
    this.chunks = new Map();
    this.cells = new Uint16Array(WIDTH * WIDTH * (MAX_Y + 1));
    this.edits = Object.create(null);
    this.codeFor = new Map([['water', WATER]]);
    this.idFor = ['', 'water'];
    this.selected = BASE_BLOCKS[0].id;
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.glass = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.67, depthWrite: false });
    this.glow = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.water = createWaterMaterial();

    this.line = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.011, 1.011, 1.011)),
      new THREE.LineBasicMaterial({ color: '#ffedb8', depthWrite: false, transparent: true, opacity: 0.94 }),
    );
    this.line.visible = false;
    this.line.renderOrder = 4;
    this.scene.add(this.line);

    this.point = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.player = new THREE.Vector3();
    this.yaw = this.pitch = this.verticalSpeed = 0;
    this.flying = false;
    this.grounded = false;
    this.jumpQueued = false;
    this.active = false;
    this.title = true;
    this.keys = new Set();
    this.sensitivity = 0.00235;
    this.lastPosition = '';
    this.lastShadowX = this.lastShadowZ = Infinity;

    this.fragments = [];
    this.fragmentGeometry = new THREE.BoxGeometry(0.13, 0.13, 0.13);
    this.lights = Array.from({ length: 4 }, () => {
      const light = new THREE.PointLight('#f1b978', 0, 7, 1.6);
      this.scene.add(light);
      return light;
    });

    this.setBlocks([]);
    this.setLighting('balanced');
    this.load();
    this.lastFrame = performance.now();
    this.animationFrame = requestAnimationFrame(this.frame.bind(this));
  }

  code(id) {
    const existing = this.codeFor.get(id);
    if (existing !== undefined) return existing;
    // A world can retain identifiers from unavailable packs until those packs are restored.
    if (this.idFor.length === 65536) return this.codeFor.get(MISSING.id);
    const code = this.idFor.length;
    this.idFor.push(id);
    this.codeFor.set(id, code);
    return code;
  }

  inWorld(x, y, z) {
    return x >= -RADIUS && x < RADIUS && z >= -RADIUS && z < RADIUS && y >= 0 && y <= MAX_Y;
  }

  index(x, y, z) {
    return (z + RADIUS) * WIDTH + x + RADIUS + y * WIDTH * WIDTH;
  }

  get(x, y, z) {
    return this.inWorld(x, y, z) ? this.cells[this.index(x, y, z)] : AIR;
  }

  put(x, y, z, value) {
    this.cells[this.index(x, y, z)] = value;
  }

  setBlocks(blockDefinitions = []) {
    const signature = JSON.stringify(blockDefinitions);
    if (this.blockSignature === signature) return;
    this.blocks = new Map([MISSING, ...TERRAIN_BLOCKS, ...BASE_BLOCKS].map((block) => [block.id, block]));
    this.code(MISSING.id);
    for (const block of blockDefinitions) {
      if (!this.blocks.has(block.id)) this.blocks.set(block.id, block);
    }

    const oldAtlas = this.atlas;
    this.atlas = createAtlas(this.blocks);
    for (const material of [this.material, this.glass, this.glow]) {
      material.map = this.atlas.texture;
      material.needsUpdate = true;
    }
    oldAtlas?.texture.dispose();
    this.blockSignature = signature;
    if (this.chunks.size) this.rebuildAll();
    this.updateLamps();
  }

  setSelected(id) {
    this.selected = id;
  }

  setLookSensitivity(value) {
    this.sensitivity = clamp(Number(value) || 1, 0.3, 3) * 0.00235;
  }

  setLighting(preset) {
    const profile = typeof preset === 'string' ? PRESETS[preset] || PRESETS.balanced : { ...PRESETS.balanced, ...preset };
    const altitude = THREE.MathUtils.degToRad(profile.sunAngle);
    this.sunDirection.set(Math.sin(0.17) * Math.cos(altitude), Math.sin(altitude), -Math.cos(0.17) * Math.cos(altitude)).normalize();
    this.sun.color.set(profile.sunColor);
    this.sun.intensity = profile.sunIntensity;
    this.ambient.color.set(profile.ambientColor);
    this.ambient.intensity = profile.ambientIntensity;
    this.ambient.groundColor.set(profile.night ? '#424e73' : '#8d8066');
    this.scene.fog.color.set(profile.fog || profile.horizon);
    this.scene.fog.density = profile.night ? 0.011 : 0.0084;

    const sky = this.sky.material.uniforms;
    sky.sky.value.set(profile.sky);
    sky.horizon.value.set(profile.horizon);
    sky.sunTint.value.set(profile.sunColor);
    sky.sunDirection.value.copy(this.sunDirection);
    sky.night.value = profile.night ? 1 : 0;

    this.water.uniforms.sunTint.value.set(profile.sunColor);
    this.water.uniforms.fogTint.value.copy(this.scene.fog.color);
    this.water.uniforms.sunDirection.value.copy(this.sunDirection);
    this.water.uniforms.night.value = profile.night ? 1 : 0;

    this.renderer.shadowMap.enabled = profile.shadows;
    this.sun.castShadow = profile.shadows;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, profile.shadows ? 1.65 : 1.25));
    this.resize();
    this.updateSun(true);
  }

  updateSun(force = false) {
    const x = Math.round(this.camera.position.x / 8) * 8;
    const z = Math.round(this.camera.position.z / 8) * 8;
    if (!force && this.lastShadowX === x && this.lastShadowZ === z) return;
    this.lastShadowX = x;
    this.lastShadowZ = z;
    this.sun.target.position.set(x, 7, z - 11);
    this.sun.position.copy(this.sunDirection).multiplyScalar(94).add(this.sun.target.position);
    this.renderer.shadowMap.needsUpdate = true;
  }

  load({ seed = DEFAULT_SEED, edits = {}, position } = {}) {
    this.seed = String(seed || DEFAULT_SEED);
    this.seedHash = hashText(this.seed);
    this.cells.fill(AIR);
    this.edits = Object.create(null);
    const heights = new Uint8Array(WIDTH * WIDTH);
    const water = WATER;
    const soil = this.code('soil');
    const turf = this.code('turf');
    const basalt = this.code('basalt');
    const slate = this.code('slate');
    const sand = this.code('sand');
    const clay = this.code('clay');
    const snow = this.code('snow');
    for (let z = -RADIUS; z < RADIUS; z++) {
      for (let x = -RADIUS; x < RADIUS; x++) {
        const height = terrainHeight(x, z, this.seedHash);
        heights[this.index(x, 0, z)] = height;
        const steep = height - Math.min(
          terrainHeight(x - 1, z, this.seedHash),
          terrainHeight(x + 1, z, this.seedHash),
          terrainHeight(x, z - 1, this.seedHash),
          terrainHeight(x, z + 1, this.seedHash),
        );
        const besideRiver = height < WATER_Y + 2;
        const exposedRock = height > 27 + noise(x, z, 10, this.seedHash ^ 551) * 7 || (steep >= 3 && height > 13);
        const upper = height > 41 ? snow : besideRiver ? sand : exposedRock ? slate : turf;
        for (let y = 0; y <= height; y++) {
          let block = basalt;
          if (y === height) block = upper;
          else if (besideRiver && y > height - 3) block = y === height - 1 ? sand : clay;
          else if (y > height - 4 && upper === turf) block = soil;
          else if (y > 8 && (y + Math.floor(noise(x, z, 12, this.seedHash) * 4)) % 8 === 0) block = slate;
          this.put(x, y, z, block);
        }
        for (let y = height + 1; y <= WATER_Y; y++) this.put(x, y, z, water);
      }
    }
    this.makeForest(heights, turf);

    // Keep the same identifiers in the save even when a pack isn't currently installed.
    if (edits && typeof edits === 'object') {
      for (const [key, id] of Object.entries(edits)) {
        const coordinates = key.split(',').map(Number);
        if (coordinates.length !== 3 || !coordinates.every(Number.isInteger)) continue;
        const [x, y, z] = coordinates;
        if (!this.inWorld(x, y, z) || y === 0 || (id !== null && (typeof id !== 'string' || !id || id.length > 120))) continue;
        this.put(x, y, z, id === null ? AIR : this.code(id));
        this.edits[coordKey(x, y, z)] = id;
      }
    }
    if (this.clouds) {
      this.scene.remove(this.clouds);
      this.clouds.children[0].geometry.dispose();
      this.clouds.children[0].material.dispose();
    }
    this.clouds = buildClouds(this.seedHash);
    this.scene.add(this.clouds);
    for (const fragment of this.fragments) {
      this.scene.remove(fragment.mesh);
      fragment.mesh.material.dispose();
    }
    this.fragments.length = 0;
    this.rebuildAll();

    this.spawn = this.findSpawn(heights);
    this.respawn(position);
    this.updateCamera();
    this.updateLamps();
    this.updateSun(true);
  }

  makeForest(heights, turf) {
    const timber = this.code('timber');
    const leaves = [this.code('leaf'), this.code('deep-leaf'), this.code('gold-leaf'), this.code('copper-leaf')];
    const spawnX = this.spawnColumn();
    for (let gz = -RADIUS + 4; gz < RADIUS - 4; gz += 4) {
      for (let gx = -RADIUS + 4; gx < RADIUS - 4; gx += 4) {
        const x = gx + Math.floor(randomAt(gx, gz, this.seedHash ^ 424) * 4);
        const z = gz + Math.floor(randomAt(gx, gz, this.seedHash ^ 937) * 4);
        const y = heights[this.index(x, 0, z)];
        const forest = noise(x, z, 18, this.seedHash ^ 3934);
        const choice = randomAt(x, z, this.seedHash ^ 567);
        if (this.get(x, y, z) !== turf || y > 29 || (x > -16 && x < 10 && z > 27 && z < 49)) continue;
        if (Math.abs(x - spawnX) <= 8 && z >= 26 && z <= 42) continue;
        if (choice > 0.14 + forest * 0.64) continue;

        const variety = randomAt(x, z, this.seedHash ^ 4223);
        const pine = variety < 0.67;
        const height = pine ? 6 + Math.floor(variety * 7) : 4 + Math.floor(variety * 3);
        const leaf = pine ? leaves[variety > 0.31 ? 1 : 0] : leaves[variety > 0.88 ? 3 : 2];
        for (let level = 1; level <= height; level++) this.put(x, y + level, z, timber);
        const first = y + (pine ? 3 : 4);
        const peak = y + height + (pine ? 2 : 1);
        for (let layer = first; layer <= peak; layer++) {
          const radius = pine ? Math.min(3, Math.floor((peak - layer + 1) * 0.62)) : layer === peak ? 1 : 2;
          for (let dz = -radius; dz <= radius; dz++) {
            for (let dx = -radius; dx <= radius; dx++) {
              if (!this.inWorld(x + dx, layer, z + dz) || this.get(x + dx, layer, z + dz) !== AIR) continue;
              if (Math.abs(dx) === radius && Math.abs(dz) === radius && radius > 0 && (pine || randomAt(x + dx, z + dz, this.seedHash ^ layer) < 0.72)) continue;
              if (radius > 1 && (dx || dz) && randomAt(x + dx, z + dz, this.seedHash ^ layer) < 0.08) continue;
              this.put(x + dx, layer, z + dz, leaf);
            }
          }
        }
      }
    }
  }

  spawnColumn() {
    return Math.floor(riverCenter(34, this.seedHash)) - 16;
  }

  findSpawn(heights) {
    const z = 34;
    const x = this.spawnColumn();
    return { x: x + 0.5, y: heights[this.index(x, 0, z)] + 1, z: z + 0.5, yaw: -0.45, pitch: -0.13 };
  }

  respawn(position = this.spawn) {
    const { x, y, z, yaw, pitch } = position;
    const valid = [x, y, z].every(Number.isFinite);
    const start = valid ? position : this.spawn;
    this.player.set(
      clamp(start.x, -RADIUS + 1, RADIUS - 1),
      clamp(start.y, 1, MAX_Y + 9),
      clamp(start.z, -RADIUS + 1, RADIUS - 1),
    );
    while (this.player.y < MAX_Y + 2 && this.collides(this.player.x, this.player.y, this.player.z)) this.player.y += 1;
    this.yaw = Number.isFinite(yaw) && valid ? yaw % (2 * Math.PI) : this.spawn.yaw;
    this.pitch = Number.isFinite(pitch) && valid ? clamp(pitch, -1.50, 1.50) : this.spawn.pitch;
    this.verticalSpeed = 0;
    this.flying = false;
    this.grounded = false;
    this.jumpQueued = false;
    this.updateCamera();
    this.publishPosition();
  }

  snapshot() {
    return {
      seed: this.seed,
      edits: { ...this.edits },
      position: { x: this.player.x, y: this.player.y, z: this.player.z, yaw: this.yaw, pitch: this.pitch },
    };
  }

  rebuildAll() {
    for (let z = -RADIUS; z < RADIUS; z += CHUNK) {
      for (let x = -RADIUS; x < RADIUS; x += CHUNK) this.rebuildChunk(x, z);
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  rebuildChunk(x, z) {
    const key = chunkKey(x, z);
    const group = new THREE.Group();
    const solid = meshData();
    const translucent = meshData();
    const glowing = meshData();
    const ripples = meshData();
    const chunkX = Math.floor(x / CHUNK) * CHUNK;
    const chunkZ = Math.floor(z / CHUNK) * CHUNK;
    if (chunkX < -RADIUS || chunkX >= RADIUS || chunkZ < -RADIUS || chunkZ >= RADIUS) return;

    for (let zi = chunkZ; zi < chunkZ + CHUNK; zi++) {
      for (let xi = chunkX; xi < chunkX + CHUNK; xi++) {
        for (let y = 0; y <= MAX_Y; y++) {
          const value = this.get(xi, y, zi);
          if (value === AIR) continue;
          if (value === WATER) {
            if (this.get(xi, y + 1, zi) === AIR) {
              addFace(ripples, DIRECTIONS[2], xi, y, zi, [0, 0, 1, 1], [1, 1, 1, 1], 0.82);
            }
            continue;
          }
          const id = this.idFor[value];
          const block = this.blocks.get(id) || MISSING;
          const glass = block.pattern === 'glass';
          const data = glass ? translucent : block.glow || block.pattern === 'glow' ? glowing : solid;
          for (const face of DIRECTIONS) {
            const [dx, dy, dz] = face.normal;
            if (y === 0 && dy === -1) continue;
            const other = this.get(xi + dx, y + dy, zi + dz);
            if (other >= 2 && (glass || this.blocks.get(this.idFor[other])?.pattern !== 'glass')) continue;
            let tile = block.id;
            if (id === 'turf' && dy === 0) tile = 'turf-side';
            if (id === 'turf' && dy === -1) tile = 'soil';
            if (id === 'timber' && dy !== 0) tile = 'timber-top';
            addFace(data, face, xi, y, zi, this.atlas.tiles.get(tile), this.shades(face, xi, y, zi));
          }
        }
      }
    }
    if (solid.indices.length) group.add(buildMesh(solid, this.material, true));
    if (glowing.indices.length) group.add(buildMesh(glowing, this.glow, true));
    if (ripples.indices.length) {
      const water = buildMesh(ripples, this.water, false);
      water.renderOrder = 1;
      group.add(water);
    }
    if (translucent.indices.length) {
      const glass = buildMesh(translucent, this.glass, false);
      glass.receiveShadow = true;
      glass.renderOrder = 2;
      group.add(glass);
    }
    const previous = this.chunks.get(key);
    if (previous) {
      for (const mesh of previous.children) mesh.geometry.dispose();
      this.terrain.remove(previous);
    }
    this.chunks.set(key, group);
    this.terrain.add(group);
  }

  shades(face, x, y, z) {
    const [dx, dy, dz] = face.normal;
    const shade = face.shade * (0.91 + randomAt(x + y * 13, z, this.seedHash) * 0.14);
    const px = x + dx;
    const py = y + dy;
    const pz = z + dz;
    return face.corners.map(([cx, cy, cz]) => {
      const ox = dx ? 0 : cx * 2 - 1;
      const oy = dy ? 0 : cy * 2 - 1;
      const oz = dz ? 0 : cz * 2 - 1;
      let first;
      let second;
      if (ox) {
        first = this.get(px + ox, py, pz);
        second = this.get(px, py + oy, pz + oz);
      } else {
        first = this.get(px, py + oy, pz);
        second = this.get(px, py, pz + oz);
      }
      const corner = this.get(px + ox, py + oy, pz + oz);
      const occlusion = first > WATER && second > WATER ? 3 : Number(first > WATER) + Number(second > WATER) + Number(corner > WATER);
      return shade * (1 - occlusion * 0.11);
    });
  }

  updateLamps() {
    let index = 0;
    for (const [coordinate, id] of Object.entries(this.edits)) {
      const block = this.blocks.get(id);
      if (!block || (!block.glow && block.pattern !== 'glow')) continue;
      const [x, y, z] = coordinate.split(',').map(Number);
      if (this.player.distanceToSquared(this.point.set(x, y, z)) > 17 * 17) continue;
      const light = this.lights[index++];
      light.color.set(block.color);
      light.position.set(x + 0.5, y + 0.5, z + 0.5);
      light.intensity = 10;
      if (index === this.lights.length) break;
    }
    for (; index < this.lights.length; index++) this.lights[index].intensity = 0;
  }

  setTitle(enabled) {
    this.title = Boolean(enabled);
    this.updateCamera();
    this.updateSun(true);
  }

  start() {
    this.active = true;
    this.setTitle(false);
  }

  pause() {
    this.active = false;
    this.keys.clear();
    this.jumpQueued = false;
    this.line.visible = false;
  }

  setKey(code, pressed) {
    if (pressed) {
      if (code === 'Space' && !this.keys.has(code)) this.jumpQueued = true;
      this.keys.add(code);
    } else this.keys.delete(code);
  }

  toggleFly() {
    this.flying = !this.flying;
    this.verticalSpeed = 0;
    this.jumpQueued = false;
    this.publishPosition();
    return this.flying;
  }

  moveLook(dx, dy) {
    if (!this.active) return;
    this.yaw = (this.yaw - dx * this.sensitivity) % (2 * Math.PI);
    this.pitch = clamp(this.pitch - dy * this.sensitivity, -1.55, 1.55);
    this.updateCamera();
  }

  collides(x, y, z) {
    if (x - PLAYER_RADIUS < -RADIUS || x + PLAYER_RADIUS >= RADIUS || z - PLAYER_RADIUS < -RADIUS || z + PLAYER_RADIUS >= RADIUS || y < 0 || y > MAX_Y + 9) return true;
    for (let zi = Math.floor(z - PLAYER_RADIUS); zi <= Math.floor(z + PLAYER_RADIUS - 0.00001); zi++) {
      for (let xi = Math.floor(x - PLAYER_RADIUS); xi <= Math.floor(x + PLAYER_RADIUS - 0.00001); xi++) {
        for (let yi = Math.floor(y); yi <= Math.floor(y + PLAYER_HEIGHT - 0.00001); yi++) {
          if (this.get(xi, yi, zi) > WATER) return true;
        }
      }
    }
    return false;
  }

  moveAxis(axis, distance) {
    if (distance === 0) return false;
    const player = this.player;
    player[axis] += distance;
    if (!this.collides(player.x, player.y, player.z)) return false;
    // A short bisection avoids both bouncing off walls and hovering slightly above a surface.
    const original = player[axis] - distance;
    let clear = 0;
    let blocked = 1;
    for (let step = 0; step < 8; step++) {
      const middle = (clear + blocked) * 0.5;
      player[axis] = original + middle * distance;
      if (this.collides(player.x, player.y, player.z)) blocked = middle;
      else clear = middle;
    }
    player[axis] = original + clear * distance;
    return true;
  }

  advance(dt) {
    const forward = Number(this.keys.has('KeyW') || this.keys.has('ArrowUp')) - Number(this.keys.has('KeyS') || this.keys.has('ArrowDown'));
    const sideways = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
    const keys = this.keys;
    const jump = this.jumpQueued;
    this.jumpQueued = false;
    const water = this.get(Math.floor(this.player.x), Math.floor(this.player.y + 0.48), Math.floor(this.player.z)) === WATER;
    const fast = keys.has('ControlLeft') || keys.has('ControlRight');
    const slow = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const speed = this.flying ? (fast ? 13 : 8.3) : water ? 3.2 : fast ? 8.2 : slow ? 2.8 : 5.4;
    const scaledSpeed = speed * dt / (forward && sideways ? Math.SQRT2 : 1);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const x = (sideways * cos - forward * sin) * scaledSpeed;
    const z = (-sideways * sin - forward * cos) * scaledSpeed;
    if (keys.has('ArrowLeft')) this.yaw += dt * 1.65;
    if (keys.has('ArrowRight')) this.yaw -= dt * 1.65;

    if (this.flying) this.verticalSpeed = (Number(keys.has('Space')) - Number(slow)) * speed;
    else if (water) {
      this.verticalSpeed = keys.has('Space') ? 4.45 : Math.max(-2.4, this.verticalSpeed - dt * 7.1);
    } else {
      if (jump && this.grounded) {
        this.verticalSpeed = 8.05;
        this.grounded = false;
      }
      this.verticalSpeed = Math.max(-25, this.verticalSpeed - dt * 23);
    }
    const steps = Math.max(1, Math.ceil(Math.abs(this.verticalSpeed * dt) / 0.16), Math.ceil(dt / 0.016));
    const dy = this.verticalSpeed * dt / steps;
    for (let i = 0; i < steps; i++) {
      this.moveAxis('x', x / steps);
      this.moveAxis('z', z / steps);
      const blocked = this.moveAxis('y', dy);
      if (blocked || dy !== 0) this.grounded = blocked && dy < 0;
      if (blocked) this.verticalSpeed = 0;
    }
    this.updateCamera();
    this.publishPosition();
  }

  publishPosition() {
    const x = Math.floor(this.player.x);
    const y = Math.floor(this.player.y + 0.001);
    const z = Math.floor(this.player.z);
    const key = coordKey(x, y, z) + '/' + this.flying;
    if (key === this.lastPosition) return;
    this.lastPosition = key;
    this.onPosition?.({ x, y, z, flying: this.flying });
    this.updateLamps();
  }

  updateCamera() {
    if (this.title) {
      const z = 47;
      this.camera.position.set(riverCenter(z, this.seedHash || 0) - 8.6, 28.2, z);
      this.camera.rotation.set(-0.068, -0.10, 0, 'YXZ');
    } else {
      this.camera.position.copy(this.player);
      this.camera.position.y += EYE_HEIGHT;
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    }
    this.camera.updateMatrixWorld();
  }

  target() {
    this.camera.getWorldDirection(this.look);
    const origin = this.camera.position;
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);
    const dx = Math.sign(this.look.x);
    const dy = Math.sign(this.look.y);
    const dz = Math.sign(this.look.z);
    const sx = Math.abs(1 / this.look.x);
    const sy = Math.abs(1 / this.look.y);
    const sz = Math.abs(1 / this.look.z);
    let tx = dx === 0 ? Infinity : (dx > 0 ? x + 1 - origin.x : origin.x - x) * sx;
    let ty = dy === 0 ? Infinity : (dy > 0 ? y + 1 - origin.y : origin.y - y) * sy;
    let tz = dz === 0 ? Infinity : (dz > 0 ? z + 1 - origin.z : origin.z - z) * sz;
    let previous;
    while (Math.min(tx, ty, tz) <= 7.5) {
      const block = this.get(x, y, z);
      if (block > WATER) return { x, y, z, block, previous };
      previous = [x, y, z];
      if (tx <= ty && tx <= tz) {
        x += dx;
        tx += sx;
      } else if (ty <= tz) {
        y += dy;
        ty += sy;
      } else {
        z += dz;
        tz += sz;
      }
    }
    const block = this.get(x, y, z);
    return block > WATER ? { x, y, z, block, previous } : null;
  }

  action(type) {
    if (!this.active || (type !== 'place' && type !== 'break')) return false;
    const target = this.target();
    if (!target || (type === 'place' && !target.previous)) return false;
    const [x, y, z] = type === 'break' ? [target.x, target.y, target.z] : target.previous;
    if (!this.inWorld(x, y, z) || y === 0) return false;
    const id = type === 'break' ? this.idFor[target.block] : this.selected;
    const current = this.get(x, y, z);
    if (type === 'place' && (current > WATER || !this.blocks.has(id))) return false;
    this.put(x, y, z, type === 'break' ? AIR : this.code(id));
    if (type === 'place' && this.collides(this.player.x, this.player.y, this.player.z)) {
      this.put(x, y, z, current);
      return false;
    }
    this.edits[coordKey(x, y, z)] = type === 'break' ? null : id;
    for (const zi of new Set([Math.floor((z - 1) / CHUNK), Math.floor((z + 1) / CHUNK)])) {
      for (const xi of new Set([Math.floor((x - 1) / CHUNK), Math.floor((x + 1) / CHUNK)])) {
        this.rebuildChunk(xi * CHUNK, zi * CHUNK);
      }
    }
    if (type === 'break') this.scatter(x, y, z, (this.blocks.get(id) || MISSING).color);
    this.updateLamps();
    this.renderer.shadowMap.needsUpdate = true;
    this.onAction?.({ type, blockId: id, x, y, z });
    this.onChange?.();
    return true;
  }

  scatter(x, y, z, color) {
    if (this.fragments.length >= 56) return;
    const material = new THREE.MeshLambertMaterial({ color });
    for (let i = 0; i < 8; i++) {
      const mesh = new THREE.Mesh(this.fragmentGeometry, material);
      mesh.position.set(x + 0.3 + Math.random() * 0.4, y + 0.35 + Math.random() * 0.3, z + 0.3 + Math.random() * 0.4);
      this.scene.add(mesh);
      this.fragments.push({
        mesh,
        time: 0,
        velocity: new THREE.Vector3((Math.random() - 0.5) * 4.2, 1.8 + Math.random() * 3.1, (Math.random() - 0.5) * 4.2),
      });
    }
  }

  animateFragments(dt) {
    for (let i = this.fragments.length - 1; i >= 0; i--) {
      const fragment = this.fragments[i];
      fragment.time += dt;
      if (fragment.time >= 0.48) {
        this.scene.remove(fragment.mesh);
        fragment.mesh.material.dispose();
        this.fragments.splice(i, 1);
      } else {
        fragment.velocity.y -= dt * 13;
        fragment.mesh.position.addScaledVector(fragment.velocity, dt);
        fragment.mesh.rotation.x += dt * 6;
        fragment.mesh.rotation.y += dt * 5;
        fragment.mesh.scale.setScalar(1 - fragment.time * 1.4);
      }
    }
  }

  resize() {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / Math.max(1, height);
      this.camera.fov = width < 660 ? 75 : 62;
      this.camera.updateProjectionMatrix();
    }
  }

  frame(time) {
    this.animationFrame = requestAnimationFrame(this.frameCallback ??= this.frame.bind(this));
    const dt = Math.min((time - this.lastFrame) / 1000, 0.075);
    this.lastFrame = time;
    if (document.hidden || dt < 0) return;
    this.resize();
    if (this.active) {
      this.advance(dt);
      const target = this.target();
      this.line.visible = Boolean(target);
      if (target) this.line.position.set(target.x + 0.5, target.y + 0.5, target.z + 0.5);
    }
    this.updateSun();
    this.animateFragments(dt);
    this.sky.position.copy(this.camera.position);
    this.water.uniforms.time.value = time / 1000;
    this.renderer.render(this.scene, this.camera);
  }
}
