const MOD_FIELDS = new Set(['id', 'name', 'description', 'version', 'blocks', 'lighting']);
const BLOCK_FIELDS = new Set(['id', 'name', 'color', 'pattern', 'glow']);
const LIGHTING_FIELDS = new Set([
  'id', 'name', 'sky', 'horizon', 'fog', 'sunColor', 'ambientColor',
  'sunIntensity', 'ambientIntensity', 'shadows', 'sunAngle',
]);
const PATTERNS = new Set(['stone', 'wood', 'brick', 'crystal', 'grass', 'sand', 'glow']);
const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

function readRecord(value, fields, label) {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label}必须是对象。`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (!fields.has(key)) throw new Error(`${label}包含不支持的字段 ${String(key).slice(0, 48)}。`);
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) {
      throw new Error(`${label}必须使用普通数据字段。`);
    }
  }
  return value;
}

function readId(value, label) {
  if (typeof value !== 'string' || value.length > 32 || !ID_PATTERN.test(value)) {
    throw new Error(`${label}须以小写英文字母开头，最多 32 个字符，可用小写字母、数字和单个连字符。`);
  }
  return value;
}

function readText(value, limit, label, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new Error(`${label}须是 ${limit} 字以内的单行文本。`);
  }
  const result = value.trim();
  if (!result && !optional) throw new Error(`${label}不能为空。`);
  return result;
}

function readColor(value, label) {
  if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) {
    throw new Error(`${label}使用六位十六进制颜色，例如 #58a78a。`);
  }
  return value.toLowerCase();
}

function readNumber(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}须是 ${min} 到 ${max} 之间的数字。`);
  }
  return value;
}

function readBoolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label}须为 true 或 false。`);
  return value;
}

function readList(value, limit, label, readEntry) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) {
    throw new Error(`${label}必须是数组，最多 ${limit} 项。`);
  }
  const ids = new Set();
  return Array.from(value, (item, index) => {
    const entry = readEntry(item, `${label}第 ${index + 1} 项`);
    if (ids.has(entry.id)) throw new Error(`${label}中的 ID ${entry.id} 重复。`);
    ids.add(entry.id);
    return entry;
  });
}

function readBlock(input, label) {
  const record = readRecord(input, BLOCK_FIELDS, label);
  const block = {
    id: readId(record.id, `${label}的 ID`),
    name: readText(record.name, 28, `${label}的名称`),
    color: readColor(record.color, `${label}的颜色`),
  };
  if (!PATTERNS.has(record.pattern)) throw new Error(`${label}的纹理类型无效。`);
  block.pattern = record.pattern;
  if (record.glow !== undefined) block.glow = readBoolean(record.glow, `${label}的 glow`);
  return block;
}

function readLighting(input, label) {
  const record = readRecord(input, LIGHTING_FIELDS, label);
  const lighting = {
    id: readId(record.id, `${label}的 ID`),
    name: readText(record.name, 28, `${label}的名称`),
    sky: readColor(record.sky, `${label}的天空颜色`),
    sunColor: readColor(record.sunColor, `${label}的太阳颜色`),
    sunIntensity: readNumber(record.sunIntensity, 0, 5, `${label}的太阳光强度`),
    ambientIntensity: readNumber(record.ambientIntensity, 0, 3, `${label}的环境光强度`),
    shadows: readBoolean(record.shadows, `${label}的 shadows`),
  };
  for (const field of ['horizon', 'fog', 'ambientColor']) {
    if (record[field] !== undefined) lighting[field] = readColor(record[field], `${label}的 ${field}`);
  }
  if (record.sunAngle !== undefined) {
    lighting.sunAngle = readNumber(record.sunAngle, -90, 90, `${label}的太阳高度角`);
  }
  return lighting;
}

export function parseMod(input) {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > 65_536) throw new Error('模组文本过大，限 65,536 个字符。');
    try {
      data = JSON.parse(input.replace(/^\uFEFF/u, ''));
    } catch {
      throw new Error('无法读取模组，请检查 JSON 语法。');
    }
  }
  const record = readRecord(data, MOD_FIELDS, '模组');
  const id = readId(record.id, '模组 ID');
  const name = readText(record.name, 32, '模组名称');
  const description = readText(record.description, 180, '模组介绍', true);
  if (typeof record.version !== 'string' || record.version.length > 24 || !VERSION_PATTERN.test(record.version)) {
    throw new Error('模组版本号使用三个点分数字，例如 1.0.0。');
  }
  const blocks = readList(record.blocks, 32, '方块', readBlock);
  const lighting = readList(record.lighting, 8, '光影', readLighting);
  if (blocks.length === 0 && lighting.length === 0) throw new Error('模组至少需要一个方块或光影预设。');
  return { id, name, description, version: record.version, blocks, lighting };
}

function entriesWithNamespacedIds(mods, field) {
  return mods.flatMap(mod => mod[field].map(entry => ({ ...entry, id: `${mod.id}:${entry.id}` })));
}

export function getModBlocks(mods) {
  return entriesWithNamespacedIds(mods, 'blocks');
}

export function getModLighting(mods) {
  return entriesWithNamespacedIds(mods, 'lighting');
}

export const BUILTIN_MODS = [
  {
    id: 'quartz-grove',
    name: '晶屿采集册',
    description: '用潮晶、苔砖和霞石给溪岸添上新的色彩。',
    version: '1.0.0',
    blocks: [
      { id: 'tide-crystal', name: '潮晶', color: '#45c4c4', pattern: 'crystal' },
      { id: 'moss-brick', name: '苔砖', color: '#7d9c56', pattern: 'brick' },
      { id: 'rose-quartz', name: '霞石', color: '#d78aa5', pattern: 'crystal' },
    ],
  },
  {
    id: 'lantern-works',
    name: '琥珀灯坊',
    description: '暖色发光方块、褐樟木和偏暖的暮色光影。',
    version: '1.0.0',
    blocks: [
      { id: 'amber-lamp', name: '琥珀灯', color: '#ffa453', pattern: 'glow', glow: true },
      { id: 'camphor', name: '褐樟木', color: '#b88159', pattern: 'wood' },
    ],
    lighting: [
      {
        id: 'amber-dusk', name: '琥珀暮色', sky: '#71889e', horizon: '#ffc184', fog: '#c6b192',
        sunColor: '#ffc278', ambientColor: '#a0b6df', sunIntensity: 1.8, ambientIntensity: 0.62,
        shadows: true, sunAngle: 15,
      },
    ],
  },
].map(parseMod);
