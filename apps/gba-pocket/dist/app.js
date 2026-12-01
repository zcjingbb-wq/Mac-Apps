import MgbaSDK from "./vendor/mgba/mgba.sdk.js";
import { readBatterySave, removeBatterySave, writeBatterySave } from "./battery.js";

const offlineAssets = window.GBAPocketOfflineAssets;

const get = (id) => document.getElementById(id);
const ui = {
  rom: get("rom-input"),
  save: get("save-input"),
  drop: get("rom-drop"),
  console: get("rom-drop").closest(".console"),
  screen: get("screen"),
  empty: get("screen-empty"),
  name: get("game-name"),
  status: get("status"),
  choose: get("choose-rom"),
  switch: get("switch-rom"),
  fullscreen: get("fullscreen"),
  pause: get("pause"),
  mute: get("mute"),
  import: get("import-save"),
  export: get("export-save"),
};

const keys = {
  up: "KeyW", left: "KeyA", down: "KeyS", right: "KeyD",
  a: "KeyJ", b: "KeyK", l: "KeyQ", r: "KeyE",
  start: "Enter", select: "ShiftRight",
};
const gameKeys = new Set(Object.values(keys));
const maxRomSize = 32 * 1024 * 1024;
const maxSaveSize = 1024 * 1024;

let current = null;
let busy = false;
let muted = false;
let paused = false;

function showStatus(message, error = false) {
  ui.status.textContent = message;
  ui.status.dataset.error = String(error);
}

function updateControls() {
  const playing = Boolean(current);
  ui.name.textContent = current?.name ?? "未载入游戏";
  ui.name.title = current?.name ?? "";
  ui.empty.hidden = playing;
  ui.choose.disabled = busy;
  ui.switch.hidden = !playing;
  ui.switch.disabled = busy;
  for (const button of [ui.fullscreen, ui.pause, ui.mute, ui.import, ui.export]) {
    button.disabled = busy || !playing;
  }
  ui.pause.textContent = paused ? "继续" : "暂停";
  ui.mute.textContent = muted ? "取消静音" : "静音";
  ui.mute.setAttribute("aria-pressed", String(muted));
}

function focusGame() {
  ui.screen.querySelector("canvas")?.focus({ preventScroll: true });
}

async function stopGame() {
  if (!current) return;
  await current.play.destroy();
  current = null;
  paused = false;
  ui.screen.replaceChildren();
}

async function startGame(rom) {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "GBA 游戏画面");
  ui.screen.replaceChildren(canvas);
  try {
    const sdk = new MgbaSDK();
    if (offlineAssets) sdk.config(offlineAssets);
    const play = await sdk
      .options({ system: "gba", volume: muted ? 0 : 1 })
      .assets({ rom: rom.bytes })
      .storage({ namespace: rom.id })
      .mount(canvas)
      .start();
    play.setControls({ keys });
    current = { ...rom, play };
    paused = false;
  } catch (error) {
    canvas.remove();
    throw error;
  }
}

async function runOperation(startMessage, onError, operation) {
  if (busy) return;
  busy = true;
  updateControls();
  showStatus(startMessage);
  try {
    await operation();
  } catch (error) {
    console.error(error);
    showStatus(typeof onError === "function" ? onError(error) : onError, true);
  } finally {
    busy = false;
    updateControls();
    focusGame();
  }
}

async function loadRom(file) {
  if (!file || busy) return;
  if (!/\.gba$/i.test(file.name) || file.size < 192 || file.size > maxRomSize) {
    showStatus("请选择大小在 32 MB 以内的有效 .gba 文件。", true);
    return;
  }

  await runOperation("正在读取游戏…", (error) => error.publicMessage ?? "启动失败。请检查 ROM 文件，或换用最新版 Chrome 或 Safari。", async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0xb2] !== 0x96) {
      throw Object.assign(new Error("Invalid GBA header"), { publicMessage: "文件缺少有效的 GBA 卡带头。" });
    }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const previous = current;
    await stopGame();
    try {
      await startGame({ id, name: file.name, bytes });
    } catch (error) {
      if (previous) {
        await startGame(previous).catch((restoreError) => console.error(restoreError));
      }
      throw error;
    }
    showStatus("运行中");
  });
}

async function importSave(file) {
  if (!current || !file || busy) return;
  if (!/\.sav$/i.test(file.name) || !file.size || file.size > maxSaveSize) {
    showStatus("请选择有效的 .sav 文件。", true);
    return;
  }
  if (!window.confirm("将以这个存档替换当前游戏的本地存档，并重启游戏。继续吗？")) {
    focusGame();
    return;
  }
  await runOperation("正在导入存档并重启…", "存档导入失败，请检查文件格式和本地存储权限。", async () => {
    const rom = current;
    const path = rom.play.storagePath;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await stopGame();
    let previous;
    let replaced = false;
    try {
      previous = await readBatterySave(path);
      await writeBatterySave(path, bytes);
      replaced = true;
      await startGame(rom);
    } catch (error) {
      if (replaced) {
        if (previous) await writeBatterySave(path, previous);
        else await removeBatterySave(path);
      }
      await startGame(rom).catch((restoreError) => console.error(restoreError));
      throw error;
    }
    showStatus("存档已导入");
  });
}

async function exportSave() {
  if (!current) return;
  await runOperation("正在读取存档…", "导出失败，请检查本地存储权限。", async () => {
    await current.play.flushSaves();
    const bytes = await readBatterySave(current.play.storagePath);
    if (!bytes?.length) {
      showStatus("还没有可导出的存档。请先在游戏内保存。", true);
      return;
    }
    const fileName = current.name.replace(/\.gba$/i, "") + ".sav";
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    showStatus("已准备存档下载");
  });
}

for (const button of [ui.choose, ui.switch]) {
  button.addEventListener("click", () => ui.rom.click());
}
ui.rom.addEventListener("change", () => {
  const [file] = ui.rom.files;
  ui.rom.value = "";
  void loadRom(file);
});
ui.import.addEventListener("click", () => ui.save.click());
ui.save.addEventListener("change", () => {
  const [file] = ui.save.files;
  ui.save.value = "";
  void importSave(file);
});
ui.export.addEventListener("click", () => void exportSave());

for (const eventName of ["dragenter", "dragover"]) {
  ui.drop.addEventListener(eventName, (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? "none" : "copy";
    if (!busy) ui.drop.dataset.dragging = "true";
  });
}
ui.drop.addEventListener("dragleave", (event) => {
  if (!ui.drop.contains(event.relatedTarget)) delete ui.drop.dataset.dragging;
});
ui.drop.addEventListener("drop", (event) => {
  event.preventDefault();
  delete ui.drop.dataset.dragging;
  if (event.dataTransfer.files.length > 1) {
    showStatus("请每次拖入一个 .gba 文件。", true);
    return;
  }
  void loadRom(event.dataTransfer.files[0]);
});
for (const eventName of ["dragover", "drop"]) {
  document.addEventListener(eventName, (event) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  });
}

ui.pause.addEventListener("click", () => {
  if (!current) return;
  paused = !paused;
  if (paused) current.play.pause("pocket");
  else current.play.resume("pocket");
  showStatus(paused ? "已暂停" : "运行中");
  updateControls();
  if (!paused) focusGame();
});
ui.mute.addEventListener("click", () => {
  if (!current) return;
  muted = !muted;
  current.play.settings.write("volume", muted ? 0 : 1);
  updateControls();
  focusGame();
});

function labelFullscreen() {
  const expanded = document.fullscreenElement || ui.console.classList.contains("is-expanded");
  ui.fullscreen.textContent = expanded ? "退出全屏" : "全屏";
}

function setExpanded(expanded) {
  ui.console.classList.toggle("is-expanded", expanded);
  document.body.classList.toggle("pocket-expanded", expanded);
  labelFullscreen();
}

ui.fullscreen.addEventListener("click", async () => {
  if (!current) return;
  const native = window.webkit?.messageHandlers?.pocketFullscreen;
  if (native) {
    native.postMessage(null);
    return;
  }
  if (ui.console.classList.contains("is-expanded")) {
    setExpanded(false);
    focusGame();
    return;
  }
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await ui.console.requestFullscreen();
  } catch (error) {
    if (!document.fullscreenElement) setExpanded(true);
    else console.error(error);
  }
  focusGame();
});
document.addEventListener("fullscreenchange", labelFullscreen);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ui.console.classList.contains("is-expanded")) {
    setExpanded(false);
    focusGame();
  }
});

function releaseControls() {
  current?.play.setControls({ keys });
}
window.addEventListener("blur", releaseControls);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseControls();
});
window.addEventListener("keydown", (event) => {
  if (!current || !gameKeys.has(event.code)) return;
  if (busy || paused || event.metaKey || event.ctrlKey || event.altKey ||
      (event.code === "Enter" && event.target instanceof HTMLButtonElement)) {
    event.stopImmediatePropagation();
  }
}, { capture: true });

window.GBAPocket = {
  flush: () => current?.play.flushSaves(),
};
updateControls();
