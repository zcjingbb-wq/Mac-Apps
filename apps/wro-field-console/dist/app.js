"use strict";

const elements = new Map(Array.from(document.querySelectorAll("[id]"), (element) => [element.id, element]));
const byId = (id) => elements.get(id);
const directions = Array.from(document.querySelectorAll("[data-dir]"));
const checks = Array.from(document.querySelectorAll("[data-check]"));
const map = document.querySelector(".map");
const track = document.querySelector(".track-scene");
const telemetry = document.querySelector(".telemetry");
const vehicleKey = document.querySelector(".vehicle-key").parentElement;
const dialog = byId("rule-modal");
const challenge = byId("challenge");
const launchAuto = byId("start-auto");
const log = byId("log-list");

const startPosition = { x: 23, y: 73, heading: 0 };
const route = [
  [23, 36], [25, 29], [30, 27], [69, 27], [74, 29], [76, 36],
  [76, 64], [74, 71], [69, 73], [30, 73], [25, 71], [23, 64]
];
const keyDirection = new Map([
  ["KeyW", "up"], ["ArrowUp", "up"], ["KeyS", "down"], ["ArrowDown", "down"],
  ["KeyA", "left"], ["ArrowLeft", "left"], ["KeyD", "right"], ["ArrowRight", "right"]
]);
const directionText = { up: "向前", down: "向后", left: "向左", right: "向右" };
const clockFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});
const pressed = new Map();
const history = [];

let mode = "practice";
let connected = true;
let stopped = false;
let autonomous = false;
let routeIndex = 0;
let position = { ...startPosition };
let frame = 0;
let lastFrameTime = 0;
let countdown;
let matchDeadline;
let timerStatus = "ready";

function setText(id, value) {
  const element = byId(id);
  if (element.textContent !== value) element.textContent = value;
}

function renderLog() {
  log.replaceChildren();
  byId("log-export").disabled = history.length === 0;

  if (history.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "暂无操作记录";
    log.append(empty);
    return;
  }

  for (const event of history.slice(-12).reverse()) {
    const row = document.createElement("li");
    const time = document.createElement("time");
    time.dateTime = event.date.toISOString();
    time.textContent = clockFormat.format(event.date);
    const marker = document.createElement("span");
    marker.className = "log-dot";
    marker.setAttribute("aria-hidden", "true");
    const description = document.createElement("span");
    description.textContent = event.message;
    row.append(time, marker, description);
    log.append(row);
  }
}

function record(message) {
  history.push({ date: new Date(), message });
  renderLog();
}

function exportLog() {
  const lines = history.map(({ date, message }) => `${date.toISOString()}\t${message}`);
  const file = new Blob(["WRO 未来工程师 · 浏览器模拟记录\n", lines.join("\n"), "\n"], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "wro-training-log.txt";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function canDrive() {
  return mode === "practice" && connected && !stopped;
}

function activeDirections() {
  return new Set(pressed.values());
}

function updatePosition() {
  const robot = byId("robot");
  robot.style.setProperty("--x", `${position.x}%`);
  robot.style.setProperty("--y", `${position.y}%`);
  robot.style.setProperty("--heading", `${position.heading}deg`);
  setText("telemetry-location", `${Math.round(position.x)} / ${Math.round(position.y)}`);
}

function updatePractice() {
  const available = canDrive();
  const active = activeDirections();
  const directionNames = [...active].map((direction) => directionText[direction]);
  const throttle = Number(active.has("up")) - Number(active.has("down"));
  byId("connection-toggle").textContent = connected ? "断开" : "连接";
  setText("connection-label", connected ? "模拟已连接" : "模拟已断开");
  byId("connection-dot").dataset.online = String(connected);
  setText("telemetry-signal", connected ? "已连接" : "已断开");
  setText("telemetry-battery", connected ? "84%" : "—");
  setText("telemetry-output", available && (autonomous || throttle !== 0) ? `${byId("speed").value}%` : "0%");
  setText("direction-status", directionNames.length ? directionNames.join(" · ") : "方向输入待机");
  setText("stop-state", stopped ? "急停已锁定" : "空格 / Esc");
  byId("reset-stop").hidden = !stopped;
  byId("stop").disabled = !connected || stopped;
  byId("speed").disabled = !available;
  byId("recenter").disabled = !available;
  launchAuto.disabled = !available;
  launchAuto.setAttribute("aria-pressed", String(autonomous));
  launchAuto.lastChild.nodeValue = autonomous ? "停止自动驾驶" : "模拟自动驾驶";
  setText("auto-state", autonomous ? "沿示意路线行驶中" : "沿示意路线自动行驶");

  for (const button of directions) {
    button.disabled = !available;
    button.dataset.active = String(active.has(button.dataset.dir));
  }

  if (mode === "practice") {
    let status = "待机";
    if (!connected) status = "模拟已断开";
    else if (stopped) status = "已急停";
    else if (autonomous) status = "自动驾驶中";
    else if (active.size) status = "手动控制中";
    setText("map-status", status);
  }
}

function cancelDrive() {
  pressed.clear();
  autonomous = false;
  window.cancelAnimationFrame(frame);
  frame = 0;
  lastFrameTime = 0;
  updatePractice();
}

function resetPosition() {
  position = { ...startPosition };
  updatePosition();
}

function emergencyStop() {
  if (!canDrive()) return;
  stopped = true;
  cancelDrive();
  record("训练模拟 · 已急停，方向和自动驾驶已锁定");
}

function turnToward(heading) {
  const turn = ((heading - position.heading) % 360 + 540) % 360 - 180;
  position.heading += turn;
}

function driveAutomatically(step, aspect) {
  const [x, y] = route[routeIndex];
  const dx = (x - position.x) * aspect;
  const dy = y - position.y;
  const distance = Math.hypot(dx, dy);

  if (distance > 0) {
    const fraction = Math.min(step / distance, 1);
    position.x += (x - position.x) * fraction;
    position.y += (y - position.y) * fraction;
    turnToward(Math.atan2(dx, -dy) * 180 / Math.PI);
  }
  if (distance <= step) routeIndex = (routeIndex + 1) % route.length;
}

function driveManually(step, dt, aspect) {
  const active = activeDirections();
  const steering = Number(active.has("right")) - Number(active.has("left"));
  const throttle = Number(active.has("up")) - Number(active.has("down"));
  position.heading += steering * (throttle || 1) * 105 * dt;
  const angle = position.heading * Math.PI / 180;
  position.x = Math.min(94, Math.max(6, position.x + Math.sin(angle) * step * throttle / aspect));
  position.y = Math.min(94, Math.max(6, position.y - Math.cos(angle) * step * throttle));
}

function animate(time) {
  frame = 0;
  if (!canDrive() || (!pressed.size && !autonomous)) {
    lastFrameTime = 0;
    return;
  }

  const dt = lastFrameTime ? Math.min((time - lastFrameTime) / 1000, 0.04) : 0;
  lastFrameTime = time;
  const step = dt * byId("speed").valueAsNumber * 0.62;
  const aspect = track.clientWidth / track.clientHeight || 1;
  if (autonomous) driveAutomatically(step, aspect);
  else driveManually(step, dt, aspect);
  updatePosition();
  frame = window.requestAnimationFrame(animate);
}

function beginAnimation() {
  if (!frame) frame = window.requestAnimationFrame(animate);
}

function beginDirection(input, direction) {
  if (!canDrive() || pressed.has(input)) return;
  if (autonomous) {
    autonomous = false;
    record("训练模拟 · 方向键接管，已停止自动驾驶");
  }
  const firstDirection = pressed.size === 0;
  pressed.set(input, direction);
  if (firstDirection) record(`训练模拟 · 手动${directionText[direction]}`);
  updatePractice();
  beginAnimation();
}

function endDirection(input) {
  if (pressed.delete(input)) updatePractice();
}

function toggleAuto() {
  if (!canDrive()) return;
  if (autonomous) {
    cancelDrive();
    record("训练模拟 · 已停止自动驾驶");
    return;
  }

  cancelDrive();
  resetPosition();
  routeIndex = 0;
  autonomous = true;
  updatePractice();
  record("训练模拟 · 从起点开始自动驾驶");
  beginAnimation();
}

function switchMode(nextMode) {
  if (mode === nextMode || timerStatus === "running") return;

  const training = nextMode === "practice";
  mode = nextMode;
  document.body.dataset.mode = nextMode;
  cancelDrive();
  byId("mode-practice").setAttribute("aria-pressed", String(training));
  byId("mode-match").setAttribute("aria-pressed", String(!training));
  byId("practice-controls").hidden = !training;
  byId("match-controls").hidden = training;
  byId("connection-toggle").closest(".device-panel").hidden = !training;
  byId("recenter").hidden = !training;
  byId("robot").hidden = !training;
  telemetry.hidden = !training;
  vehicleKey.hidden = !training;
  map.setAttribute("aria-label", training ? "训练用示意赛道" : "赛程演练用静态示意赛道");
  setText("map-caption", training ? "车辆位置与行驶方向" : "静态赛道示意");
  setText("map-mode", training ? "训练模拟" : "赛程演练");
  setText("bottom-mode", training ? "训练模拟 · 仅浏览器内运行" : "赛程演练 · 仅本地观赛计时");
  if (!training) setText("map-status", "观赛模式");
  record(training ? "已进入训练模拟" : "已进入赛程演练 · 仅记录本地时间");
}

function roundDuration() {
  return Number(challenge.value);
}

function currentChallenge() {
  return challenge.selectedOptions[0].textContent;
}

function displayTime(seconds) {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  const remainder = String(seconds % 60).padStart(2, "0");
  setText("timer", `${minutes}:${remainder}`);
}

function updateChecklist() {
  const checked = checks.filter((check) => check.checked).length;
  const running = timerStatus === "running";
  setText("checklist-count", `${checked} / ${checks.length}`);
  byId("start-timer").disabled = timerStatus !== "ready" || checked !== checks.length;
  byId("finish-timer").disabled = !running;
  byId("reset-timer").disabled = running;
  byId("mode-practice").disabled = running;
  byId("checklist").disabled = timerStatus !== "ready";
  challenge.disabled = running;
}

function completeTimer(timedOut) {
  if (timerStatus !== "running") return;
  const remaining = Math.max(0, Math.ceil((matchDeadline - Date.now()) / 1000));
  window.clearInterval(countdown);
  timerStatus = "finished";
  displayTime(remaining);
  setText("timer-state", timedOut || remaining === 0 ? "时间到" : "计时结束");
  record(`赛程演练 · ${currentChallenge()}${timedOut || remaining === 0 ? "时间到" : "已结束观赛计时"}`);
  updateChecklist();
}

function tickTimer() {
  const remaining = Math.max(0, Math.ceil((matchDeadline - Date.now()) / 1000));
  displayTime(remaining);
  if (remaining === 0) completeTimer(true);
}

function startTimer() {
  if (mode !== "match" || byId("start-timer").disabled) return;
  timerStatus = "running";
  matchDeadline = Date.now() + roundDuration() * 1000;
  setText("timer-state", "观赛计时中");
  updateChecklist();
  record(`赛程演练 · ${currentChallenge()}开始观赛计时`);
  tickTimer();
  countdown = window.setInterval(tickTimer, 125);
}

function resetTimer() {
  if (timerStatus === "running") return;
  timerStatus = "ready";
  for (const check of checks) check.checked = false;
  displayTime(roundDuration());
  setText("timer-state", "待发车");
  updateChecklist();
}

function updateChallenge() {
  const summary = byId("challenge-summary");
  if (summary) summary.textContent = challenge.selectedOptions[0].dataset.summary || summary.textContent;
}

for (const button of directions) {
  const direction = button.dataset.dir;
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !canDrive()) return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    beginDirection(`pointer-${event.pointerId}`, direction);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(type, (event) => endDirection(`pointer-${event.pointerId}`));
  }
}

window.addEventListener("keydown", (event) => {
  if (!canDrive() || dialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target instanceof Element ? event.target : document.body;
  const editing = target.closest("input, select, textarea, [contenteditable='true']");
  const interactive = editing || target.closest("button, a");
  const active = pressed.size > 0 || autonomous;
  if (event.code === "Escape" || (event.code === "Space" && (active || !interactive))) {
    event.preventDefault();
    emergencyStop();
    return;
  }
  const direction = event.code === "Enter" ? target.dataset.dir : keyDirection.get(event.code);
  if (direction && !editing) {
    event.preventDefault();
    if (!event.repeat) beginDirection(event.code, direction);
  }
});

window.addEventListener("keyup", (event) => endDirection(event.code));

function pauseWhenUnfocused() {
  if (!pressed.size && !autonomous) return;
  cancelDrive();
  record("训练模拟 · 页面失去焦点，已停止运动");
}

window.addEventListener("blur", pauseWhenUnfocused);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pauseWhenUnfocused();
  else if (timerStatus === "running") tickTimer();
});

byId("mode-practice").addEventListener("click", () => switchMode("practice"));
byId("mode-match").addEventListener("click", () => switchMode("match"));
byId("connection-toggle").addEventListener("click", () => {
  connected = !connected;
  cancelDrive();
  record(connected ? "训练模拟 · 模拟机械车已连接" : "训练模拟 · 模拟机械车已断开");
});
byId("speed").addEventListener("input", () => {
  setText("speed-value", `${byId("speed").value}%`);
  updatePractice();
});
byId("recenter").addEventListener("click", () => {
  cancelDrive();
  resetPosition();
  record("训练模拟 · 回到起点");
});
launchAuto.addEventListener("click", toggleAuto);
byId("stop").addEventListener("click", emergencyStop);
byId("reset-stop").addEventListener("click", () => {
  stopped = false;
  updatePractice();
  record("训练模拟 · 已解除急停");
});
byId("checklist").addEventListener("change", updateChecklist);
challenge.addEventListener("change", () => {
  resetTimer();
  updateChallenge();
  record(`赛程演练 · 选择${currentChallenge()}`);
});
byId("start-timer").addEventListener("click", startTimer);
byId("finish-timer").addEventListener("click", () => completeTimer(false));
byId("reset-timer").addEventListener("click", () => {
  resetTimer();
  record("赛程演练 · 本轮已重置");
});
byId("log-clear").addEventListener("click", () => {
  history.length = 0;
  renderLog();
});
byId("log-export").addEventListener("click", exportLog);
byId("rule-open").addEventListener("click", () => {
  if (pressed.size || autonomous) {
    cancelDrive();
    record("训练模拟 · 打开规则参考，已停止运动");
  }
  dialog.showModal();
});
byId("rule-close").addEventListener("click", () => dialog.close());

document.body.dataset.mode = mode;
updatePractice();
updateChecklist();
updateChallenge();
record("训练模拟 · 模拟机械车已连接");
