import { BASE_BLOCKS, VoxelGame } from './game.js';
import { BUILTIN_MODS, getModBlocks, getModLighting, parseMod } from './mods.js';

const storageKey = 'voxel-reach:save-v1';
const maxWorlds = 8;
const maxMods = 24;
const profiles = [
  { id: 'cinematic', name: '琥珀天光', description: '暖色斜阳、景深雾与柔和投影', color: 'linear-gradient(110deg,#586e6c,#e6b776,#f9dd93)' },
  { id: 'balanced', name: '清晨', description: '明亮日光与清晰的地形层次', color: 'linear-gradient(110deg,#76a9b9,#c1dcae,#f0e3b4)' },
  { id: 'moonlight', name: '暮蓝月夜', description: '蓝紫天空、冷色月光与夜雾', color: 'linear-gradient(110deg,#181d43,#526296,#c3b8d9)' },
  { id: 'performance', name: '轻量光', description: '保留色彩与基础光照，关闭实时阴影', color: 'linear-gradient(110deg,#678789,#9aab82,#c6c79e)' },
];
const panelTitles = {
  world: ['WORLD', '世界'], mods: ['MODS', '模组'], lighting: ['LIGHTING', '光影'],
  inventory: ['BLOCKS', '方块库'], help: ['CONTROLS', '操作指南'], pause: ['PAUSED', '游戏暂停'],
};
const $ = (id) => document.getElementById(id);
const canvas = $('world');
const panel = $('panel');
const content = $('panel-content');
const localState = readState();
const movementCodes = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight']);

let game;
let mode = 'title';
let currentPanel = '';
let blockLibrary = BASE_BLOCKS;
let currentBlocks = BASE_BLOCKS.map(block => block.id).slice(0, 9);
let selectedSlot = 0;
let toastTimer;
let saveFailed = false;
let activeDrag;
let lockAttempt = 0;
let dragHintShown = false;

function readState() {
  const firstWorld = { id: 'amber-valley', name: '琥珀河谷', seed: 'amber-valley', edits: {} };
  const initial = { worlds: [firstWorld], active: firstWorld.id, imported: [], enabled: ['quartz-grove'], profile: 'cinematic' };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (!saved || !Array.isArray(saved.worlds)) return initial;
    const worlds = saved.worlds.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.seed === 'string').slice(0, maxWorlds);
    if (!worlds.length) return initial;
    const imported = [];
    if (Array.isArray(saved.imported)) {
      for (const candidate of saved.imported.slice(0, maxMods)) {
        try {
          const mod = parseMod(candidate);
          if (![...BUILTIN_MODS, ...imported].some(item => item.id === mod.id)) imported.push(mod);
        } catch {
          // Invalid entries from older local data leave the rest of the save usable.
        }
      }
    }
    return {
      worlds, imported,
      active: worlds.some(world => world.id === saved.active) ? saved.active : worlds[0].id,
      enabled: Array.isArray(saved.enabled) ? [...new Set(saved.enabled.filter(id => typeof id === 'string'))] : initial.enabled,
      profile: typeof saved.profile === 'string' ? saved.profile : initial.profile,
    };
  } catch {
    return initial;
  }
}

function activeWorld() {
  return localState.worlds.find(world => world.id === localState.active);
}

function mods() {
  return [...BUILTIN_MODS, ...localState.imported];
}

function enabledMods() {
  return mods().filter(mod => localState.enabled.includes(mod.id));
}

function lightOptions() {
  return [
    ...profiles,
    ...getModLighting(enabledMods()).map(light => ({
      id: light.id,
      name: light.name,
      description: '模组光影',
      color: 'linear-gradient(110deg,' + light.sky + ',' + (light.horizon ?? light.sunColor) + ')',
      config: light,
    })),
  ];
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(localState));
    saveFailed = false;
  } catch {
    if (!saveFailed) notify('本地存储不可用，当前进度保留在此页面内。');
    saveFailed = true;
  }
}

function saveWorld() {
  if (!game) return;
  Object.assign(activeWorld(), game.snapshot());
  persist();
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(label, callback, style = 'secondary') {
  const node = element('button', 'button ' + style, label);
  node.type = 'button';
  node.addEventListener('click', callback);
  return node;
}

function notify(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3100);
}

function updateWorldLabel() {
  $('scene-name').textContent = activeWorld().name;
  $('scene-seed').textContent = activeWorld().seed;
  $('enter').firstElementChild.textContent = activeWorld().position ? '继续世界' : '进入世界';
}

function applyLighting() {
  const light = lightOptions().find(option => option.id === localState.profile) ?? profiles[0];
  localState.profile = light.id;
  $('light-status').textContent = light.name;
  game?.setLighting(light.config ?? light.id);
}

function findBlock(id) {
  return blockLibrary.find(block => block.id === id);
}

function swatch(block) {
  const node = element('span', 'swatch');
  node.style.setProperty('--swatch', block.color);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function selectSlot(index, refresh = true) {
  selectedSlot = index;
  const block = findBlock(currentBlocks[index]);
  if (!block) return;
  game?.setSelected(block.id);
  $('selected-name').textContent = block.name;
  if (refresh) updateHotbar();
}

function updateHotbar() {
  const keys = $('hotbar');
  keys.replaceChildren();
  currentBlocks.forEach((id, index) => {
    const block = findBlock(id);
    if (!block) return;
    const slot = element('button', 'slot' + (index === selectedSlot ? ' selected' : ''));
    slot.type = 'button';
    slot.title = block.name;
    slot.setAttribute('aria-label', (index + 1) + ' ' + block.name);
    slot.setAttribute('aria-pressed', String(index === selectedSlot));
    slot.append(swatch(block), element('span', 'slot-number', String(index + 1)));
    slot.addEventListener('click', () => selectSlot(index));
    keys.append(slot);
  });
}

function applyMods() {
  const active = enabledMods();
  const blocks = getModBlocks(active);
  blockLibrary = [...BASE_BLOCKS, ...blocks];
  currentBlocks = currentBlocks.map((id, index) => findBlock(id) ? id : BASE_BLOCKS[index].id);
  $('mod-count').textContent = String(active.length);
  game?.setBlocks(blocks);
  selectSlot(selectedSlot);
  applyLighting();
}

function requestLock() {
  if (!game || matchMedia('(pointer: coarse)').matches || !canvas.requestPointerLock || panel.open) return;
  const attempt = ++lockAttempt;
  const showFallback = () => {
    if (mode === 'play' && !dragHintShown && attempt === lockAttempt) {
      dragHintShown = true;
      notify('可按住鼠标拖动视角。');
    }
  };
  try {
    const result = canvas.requestPointerLock();
    result?.catch(showFallback);
  } catch {
    showFallback();
  }
}

function resume(lock) {
  if (!game || mode !== 'play') return;
  game.start();
  if (lock) requestLock();
}

function enterWorld() {
  if (!game) return;
  mode = 'play';
  document.body.dataset.mode = mode;
  $('hud').hidden = false;
  game.setTitle(false);
  if (panel.open) panel.close();
  resume(true);
}

function goToTitle() {
  if (mode === 'play') saveWorld();
  mode = 'title';
  document.body.dataset.mode = mode;
  $('hud').hidden = true;
  game?.pause();
  game?.setTitle(true);
  if (document.pointerLockElement) document.exitPointerLock();
  if (panel.open) panel.close();
  updateWorldLabel();
}

function openPanel(name) {
  activeDrag = null;
  if (mode === 'play' && !panel.open) {
    game.pause();
    saveWorld();
  }
  currentPanel = name;
  renderPanel();
  if (!panel.open) panel.showModal();
  if (document.pointerLockElement === canvas) document.exitPointerLock();
}

function closePanel(lock = false) {
  if (!panel.open) return;
  panel.close();
  if (mode === 'play') resume(lock);
}

function renderPanel() {
  const [kicker, title] = panelTitles[currentPanel];
  $('panel-kicker').textContent = kicker;
  $('panel-title').textContent = title;
  content.replaceChildren();
  const renderers = {
    world: renderWorlds, mods: renderMods, lighting: renderLighting,
    inventory: renderInventory, help: renderHelp, pause: renderPause,
  };
  renderers[currentPanel]();
}

function loadWorld(world) {
  if (!game) return;
  if (mode === 'play') goToTitle();
  localState.active = world.id;
  game.load(world);
  game.setTitle(true);
  persist();
  updateWorldLabel();
}

function renderWorlds() {
  content.append(element('p', 'panel-note', '地形由种子生成。世界和搭建进度自动保存在当前浏览器。'));
  for (const world of localState.worlds) {
    const active = world.id === localState.active;
    const card = element('div', 'panel-card panel-row');
    const label = element('div');
    label.append(element('strong', '', world.name), element('small', '', world.seed + (active ? ' · 当前世界' : '')));
    const select = button(active ? '进入' : '载入', () => {
      if (!game) return;
      if (!active) loadWorld(world);
      if (mode === 'title') enterWorld();
      else closePanel(true);
    }, (active ? 'primary' : 'secondary') + ' mini');
    select.disabled = !game;
    card.append(label, select);
    content.append(card);
  }
  if (localState.worlds.length >= maxWorlds) {
    content.append(element('p', 'panel-notice', '已达到 8 个本地世界的上限。'));
    return;
  }
  const form = element('form');
  form.append(element('h3', 'section-heading', '新建世界'));
  const nameField = element('label', 'form-field', '世界名称');
  const nameInput = element('input');
  nameInput.name = 'worldName';
  nameInput.maxLength = 30;
  nameInput.placeholder = '无名河谷';
  nameField.append(nameInput);
  const seedField = element('label', 'form-field', '种子');
  const seedInput = element('input');
  seedInput.name = 'seed';
  seedInput.maxLength = 48;
  seedInput.placeholder = '留空生成随机种子';
  seedField.append(seedInput);
  const create = element('button', 'button primary', '创建并进入');
  create.type = 'submit';
  create.disabled = !game;
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!game || localState.worlds.length >= maxWorlds) return;
    const id = crypto.getRandomValues(new Uint32Array(2)).join('-');
    const world = { id, name: nameInput.value.trim() || '无名河谷', seed: seedInput.value.trim() || id, edits: {} };
    localState.worlds.push(world);
    loadWorld(world);
    enterWorld();
  });
  form.append(nameField, seedField, create);
  content.append(form);
}

function renderMods() {
  content.append(element('p', 'panel-note', '模组可添加方块和光影，可以随时启用或停用。已放置的模组方块会在停用时显示为占位方块，重新启用后恢复外观。'));
  for (const mod of mods()) {
    const enabled = localState.enabled.includes(mod.id);
    const installed = localState.imported.includes(mod);
    const card = element('div', 'panel-card panel-row');
    const label = element('div');
    const details = [mod.blocks.length && mod.blocks.length + ' 种方块', mod.lighting.length && mod.lighting.length + ' 套光影'].filter(Boolean).join(' · ');
    label.append(element('strong', '', mod.name), element('small', '', mod.description || details));
    if (mod.description) label.append(element('small', '', details + ' · v' + mod.version));
    const actions = element('div', 'action-stack');
    const toggle = button(enabled ? '停用' : '启用', () => {
      localState.enabled = enabled ? localState.enabled.filter(id => id !== mod.id) : [...localState.enabled, mod.id];
      applyMods();
      persist();
      renderPanel();
      document.getElementById('toggle-' + mod.id)?.focus();
    }, (enabled ? 'secondary' : 'primary') + ' mini');
    toggle.id = 'toggle-' + mod.id;
    toggle.setAttribute('aria-label', (enabled ? '停用' : '启用') + ' ' + mod.name);
    actions.append(toggle);
    if (installed) actions.append(button('卸载', () => {
      localState.imported = localState.imported.filter(item => item.id !== mod.id);
      localState.enabled = localState.enabled.filter(id => id !== mod.id);
      applyMods();
      persist();
      renderPanel();
      notify('已卸载 ' + mod.name);
    }, 'secondary mini'));
    card.append(label, actions);
    content.append(card);
  }
  const actions = element('div', 'panel-actions');
  actions.append(button('导入 JSON 模组', () => $('mod-file').click(), 'primary'));
  const example = element('a', 'button secondary', '下载示例模组');
  example.href = './mods/tidal-stone.voxel.json';
  example.download = 'tidal-stone.voxel.json';
  actions.append(example);
  content.append(actions, element('p', 'panel-note', '支持方野的 JSON 模组格式。'));
}

function renderLighting() {
  const grid = element('div', 'lighting-grid');
  for (const light of lightOptions()) {
    const node = element('button', 'panel-card light-card');
    node.type = 'button';
    node.id = 'light-' + light.id;
    node.setAttribute('aria-pressed', String(light.id === localState.profile));
    const bar = element('span', 'light-preview');
    bar.style.setProperty('--preview', light.color);
    node.append(bar, element('strong', '', light.name), element('small', '', light.description));
    node.addEventListener('click', () => {
      localState.profile = light.id;
      applyLighting();
      persist();
      renderPanel();
      document.getElementById('light-' + light.id)?.focus();
    });
    grid.append(node);
  }
  content.append(grid);
}

function renderInventory() {
  const grid = element('div', 'block-grid');
  for (const block of blockLibrary) {
    const node = element('button', 'panel-card block-card');
    node.type = 'button';
    node.setAttribute('aria-pressed', String(block.id === currentBlocks[selectedSlot]));
    node.append(swatch(block), element('strong', '', block.name));
    node.addEventListener('click', () => {
      const existing = currentBlocks.indexOf(block.id);
      if (existing >= 0) selectSlot(existing);
      else {
        currentBlocks[selectedSlot] = block.id;
        selectSlot(selectedSlot);
      }
      closePanel(true);
    });
    grid.append(node);
  }
  content.append(element('p', 'panel-note', '选择方块可替换当前快捷栏槽位，或切换到该方块所在的槽位。'), grid);
}

function renderHelp() {
  const list = element('dl', 'help-list');
  const rows = [
    ['WASD / ↑ ↓', '移动'], ['鼠标 / ← →', '转动视角'], ['左键 / 右键', '挖掘 / 放置'],
    ['空格 / Shift', '跳跃，飞行时上升 / 下降'], ['F', '切换飞行'], ['1–9 / 滚轮', '切换快捷栏方块'],
    ['E / M / L', '方块库 / 模组 / 光影'], ['Esc', '暂停'],
  ];
  for (const [key, value] of rows) {
    const term = element('dt');
    term.append(element('kbd', '', key));
    list.append(term, element('dd', '', value));
  }
  content.append(list, element('p', 'panel-note', '触屏可用方向键移动，在画面上拖动视角。'));
}

function renderPause() {
  const options = element('div', 'panel-actions');
  options.append(
    button('继续游戏', () => closePanel(true), 'primary'),
    button('返回封面', goToTitle),
    button('回到出生点', () => { game.respawn(); saveWorld(); closePanel(true); }),
    button('切换飞行', () => { toggleFlying(); closePanel(true); }),
  );
  const choices = element('div', 'panel-actions');
  for (const id of ['inventory', 'world', 'mods', 'lighting', 'help']) {
    choices.append(button(panelTitles[id][1], () => openPanel(id)));
  }
  content.append(options, choices);
}

function toggleFlying() {
  const flying = game.toggleFly();
  notify(flying ? '飞行已开启' : '飞行已关闭');
}

$('enter').addEventListener('click', enterWorld);
$('brand').addEventListener('click', goToTitle);
$('close-panel').addEventListener('click', () => closePanel(true));
panel.addEventListener('cancel', event => {
  event.preventDefault();
  closePanel(true);
});
for (const node of document.querySelectorAll('[data-panel]')) {
  node.addEventListener('click', () => openPanel(node.dataset.panel));
}
$('fullscreen').hidden = !document.documentElement.requestFullscreen;
$('fullscreen').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    notify('当前浏览器无法开启全屏。');
  }
});

$('mod-file').addEventListener('change', async event => {
  const input = event.target;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    if (file.size > 262_144) throw new Error('模组文件过大。');
    const mod = parseMod(await file.text());
    if (BUILTIN_MODS.some(item => item.id === mod.id)) throw new Error('该 ID 已由内置模组使用。');
    const index = localState.imported.findIndex(item => item.id === mod.id);
    if (index < 0 && localState.imported.length >= maxMods) throw new Error('已达到 24 个外部模组的上限。');
    if (index < 0) localState.imported.push(mod);
    else localState.imported[index] = mod;
    if (!localState.enabled.includes(mod.id)) localState.enabled.push(mod.id);
    applyMods();
    persist();
    if (panel.open && currentPanel === 'mods') renderPanel();
    notify((index < 0 ? '已安装并启用 ' : '已更新并启用 ') + mod.name);
  } catch (error) {
    notify(error instanceof Error ? error.message : '导入模组失败。');
  }
});

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== canvas && mode === 'play' && !panel.open) openPanel('pause');
});
document.addEventListener('mousemove', event => {
  if (document.pointerLockElement === canvas && mode === 'play' && !panel.open) {
    game.moveLook(event.movementX, event.movementY);
  }
});
document.addEventListener('mousedown', event => {
  if (mode !== 'play' || panel.open || document.pointerLockElement !== canvas || event.target !== canvas) return;
  if (event.button === 0 || event.button === 2) game.action(event.button === 0 ? 'break' : 'place');
});
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('pointerdown', event => {
  if (mode !== 'play' || panel.open || document.pointerLockElement === canvas || !event.isPrimary) return;
  activeDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (!activeDrag || activeDrag.id !== event.pointerId || mode !== 'play' || panel.open) return;
  const dx = event.clientX - activeDrag.x;
  const dy = event.clientY - activeDrag.y;
  if (Math.abs(dx) + Math.abs(dy) < 2 && !activeDrag.moved) return;
  activeDrag.moved = true;
  activeDrag.x = event.clientX;
  activeDrag.y = event.clientY;
  game.moveLook(dx, dy);
});
canvas.addEventListener('pointerup', event => {
  if (!activeDrag || activeDrag.id !== event.pointerId) return;
  if (!activeDrag.moved && event.pointerType === 'mouse' && mode === 'play' && !panel.open) {
    if (event.button === 0 || event.button === 2) game.action(event.button === 0 ? 'break' : 'place');
  }
  activeDrag = null;
});
canvas.addEventListener('pointercancel', () => { activeDrag = null; });
canvas.addEventListener('wheel', event => {
  if (mode !== 'play' || panel.open || event.deltaY === 0) return;
  event.preventDefault();
  selectSlot((selectedSlot + Math.sign(event.deltaY) + currentBlocks.length) % currentBlocks.length);
}, { passive: false });

document.addEventListener('keydown', event => {
  if (mode !== 'play' || panel.open || !game || event.ctrlKey || event.metaKey || event.altKey) return;
  const code = event.code;
  if (movementCodes.has(code)) {
    event.preventDefault();
    game.setKey(code, true);
    return;
  }
  if (event.repeat) return;
  const menu = { KeyE: 'inventory', KeyM: 'mods', KeyL: 'lighting', Escape: 'pause' }[code];
  if (menu) {
    event.preventDefault();
    openPanel(menu);
  } else if (code === 'KeyF') toggleFlying();
  else if (/^Digit[1-9]$/.test(code)) selectSlot(Number(code.at(-1)) - 1);
});
document.addEventListener('keyup', event => {
  if (movementCodes.has(event.code)) game?.setKey(event.code, false);
});
window.addEventListener('blur', () => {
  for (const code of movementCodes) game?.setKey(code, false);
});
for (const node of document.querySelectorAll('[data-hold]')) {
  node.addEventListener('pointerdown', event => {
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    game?.setKey(node.dataset.hold, true);
  });
  for (const signal of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    node.addEventListener(signal, () => game?.setKey(node.dataset.hold, false));
  }
}
for (const node of document.querySelectorAll('[data-world-action]')) {
  node.addEventListener('click', () => game?.action(node.dataset.worldAction));
}
window.addEventListener('pagehide', () => { if (mode === 'play') saveWorld(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && mode === 'play') saveWorld();
});
setInterval(() => { if (mode === 'play' && !panel.open) saveWorld(); }, 5000);

try {
  game = new VoxelGame(canvas, {
    onChange: saveWorld,
    onPosition: ({ x, y, z, flying }) => {
      $('coordinates').textContent = `X ${Math.floor(x)}  Y ${Math.floor(y)}  Z ${Math.floor(z)}${flying ? ' · 飞行' : ''}`;
    },
  });
  applyMods();
  game.load(activeWorld());
  game.setTitle(true);
  updateWorldLabel();
  $('enter').disabled = false;
  document.documentElement.dataset.appReady = 'true';
} catch (error) {
  console.error(error);
  $('enter').firstElementChild.textContent = '世界无法加载';
  $('intro-hint').textContent = '请使用支持 WebGL 的浏览器并开启硬件加速。';
}
