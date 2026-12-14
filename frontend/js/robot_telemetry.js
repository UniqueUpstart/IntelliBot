import {
  TELEMETRY_PROTOCOL_VERSION,
  motionModeLabel,
  normalizeTelemetrySnapshot,
  rosImuQuaternionToThree,
  TELEMETRY_ROBOT_PROFILES,
} from './robot_telemetry_protocol.js';

const STORAGE_KEY_PREFIX = 'primebotx.telemetry-endpoint';
const SOCKET_STALE_MS = 1500;

const openButton = document.querySelector('[data-live-open]');
const dialog = document.querySelector('[data-live-dialog]');
const endpointInput = document.querySelector('[data-live-endpoint]');
const connectButton = document.querySelector('[data-live-connect]');
const disconnectButton = document.querySelector('[data-live-disconnect]');
const closeButtons = [...document.querySelectorAll('[data-live-close]')];
const feedback = document.querySelector('[data-live-feedback]');
const topLabel = document.querySelector('[data-live-label]');
const dialogStatus = document.querySelector('[data-live-dialog-status]');
const stageSource = document.querySelector('[data-stage-source]');
const stageHint = document.querySelector('[data-stage-hint]');
const modelPicker = document.querySelector('[data-model-picker]');

let socket = null;
let watchdog = 0;
let lastHealthyAt = 0;
let live = false;

function defaultEndpoint() {
  const host = window.location.hostname || '127.0.0.1';
  return `ws://${host}:8765/telemetry?token=`;
}

function storageKey(model) {
  return `${STORAGE_KEY_PREFIX}.${model}`;
}

function storedEndpoint(model = 'q1') {
  try {
    return localStorage.getItem(storageKey(model)) || defaultEndpoint();
  } catch (error) {
    return defaultEndpoint();
  }
}

function rememberEndpoint(endpoint, model) {
  try {
    localStorage.setItem(storageKey(model), endpoint);
  } catch (error) {
    // Storage can be unavailable in private browsing.
  }
}

function setStatus(state, topText, detailText, feedbackText = '') {
  openButton.dataset.state = state;
  topLabel.textContent = topText;
  dialogStatus.textContent = detailText;
  dialogStatus.dataset.state = state;
  feedback.textContent = feedbackText;
  feedback.dataset.state = feedbackText ? 'error' : '';
}

function validWebSocketUrl(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'ws:' || url.protocol === 'wss:')
      && Boolean(url.searchParams.get('token'));
  } catch (error) {
    return false;
  }
}

function startWatchdog() {
  window.clearInterval(watchdog);
  watchdog = window.setInterval(() => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (performance.now() - lastHealthyAt > SOCKET_STALE_MS) {
      fail('遥测超过 1.5 秒没有有效更新');
    }
  }, 250);
}

function restoreLocalMode() {
  live = false;
  const sim = window.__q1OfficialSim;
  if (sim?.leaveLiveMode) sim.leaveLiveMode();
  stageSource.textContent = '未连接仿真器或真机';
  stageHint.textContent = '左键拖关节 · 右键拖视角 · 滚轮缩放';
  connectButton.hidden = false;
  disconnectButton.hidden = true;
}

function stopSocket() {
  window.clearInterval(watchdog);
  watchdog = 0;
  const previous = socket;
  socket = null;
  if (previous && previous.readyState < WebSocket.CLOSING) {
    previous.close(1000, 'client disconnected');
  }
  restoreLocalMode();
}

function fail(message) {
  stopSocket();
  setStatus('error', '真机连接异常', message, message);
}

function enterLiveMode(model) {
  const sim = window.__q1OfficialSim;
  if (!sim?.enterLiveMode || !sim.enterLiveMode(model)) {
    throw new Error(`${TELEMETRY_ROBOT_PROFILES[model]?.label || model} 模型尚未就绪`);
  }
  live = true;
}

function applySnapshot(snapshot) {
  const sim = window.__q1OfficialSim;
  if (!sim?.applyLiveTelemetry) throw new Error('仿真页没有实时姿态接口');
  if (!live) enterLiveMode(snapshot.robotModel);
  const imu = rosImuQuaternionToThree(snapshot.imu);
  if (!sim.applyLiveTelemetry({...snapshot, imu})) {
    throw new Error(`实时姿态未能写入 ${snapshot.robotModel.toUpperCase()} 模型`);
  }
  lastHealthyAt = performance.now();

  const mode = motionModeLabel(snapshot.motionMode);
  const label = TELEMETRY_ROBOT_PROFILES[snapshot.robotModel].label;
  const battery = `${Math.round(snapshot.bms.soc)}%`;
  const warning = snapshot.outOfLimits.length
    ? ` · ${snapshot.outOfLimits.length} 个关节超限`
    : '';
  setStatus(
    snapshot.outOfLimits.length ? 'warning' : 'live',
    `${label} 真机 ${battery} · ${mode}${warning}`,
    `${label} 实时只读 · ${mode} · 电量 ${battery}${snapshot.bms.charging ? ' · 充电中' : ''}`,
  );
  stageSource.textContent = `${label} 真机只读 · 序号 ${snapshot.sequence} · ${mode}`;
  stageHint.textContent = '真机只读 · 按住右键拖动视角 · 滚轮缩放';
  if (dialog.open) dialog.close();
}

function handleMessage(event) {
  let raw;
  try {
    raw = JSON.parse(event.data);
  } catch (error) {
    fail('收到无法解析的遥测消息');
    return;
  }
  const selectedModel = window.__q1OfficialSim?.model;
  const snapshot = normalizeTelemetrySnapshot(raw, selectedModel);
  if (!snapshot.valid) {
    if (snapshot.waiting) {
      setStatus('connecting', '等待真机遥测', snapshot.reason);
      return;
    }
    fail(snapshot.reason);
    return;
  }

  try {
    applySnapshot(snapshot);
  } catch (error) {
    fail(error.message);
  }
}

function connect() {
  const endpoint = endpointInput.value.trim();
  if (!validWebSocketUrl(endpoint)) {
    setStatus(
      'error',
      '地址格式错误',
      '连接失败',
      '请输入包含 token 的 ws:// 或 wss:// 地址',
    );
    return;
  }
  const sim = window.__q1OfficialSim;
  if (!sim?.ready) {
    setStatus('error', '模型尚未就绪', '连接失败', '请等待机器人模型加载完成');
    return;
  }

  stopSocket();
  rememberEndpoint(endpoint, sim.model);
  lastHealthyAt = performance.now();
  setStatus('connecting', '正在连接真机', '正在建立只读连接');
  connectButton.hidden = true;
  disconnectButton.hidden = false;

  let currentSocket;
  try {
    currentSocket = new WebSocket(endpoint);
    socket = currentSocket;
  } catch (error) {
    fail(error.message);
    return;
  }
  currentSocket.addEventListener('open', () => {
    if (socket !== currentSocket) return;
    lastHealthyAt = performance.now();
    startWatchdog();
    setStatus(
      'connecting',
      '等待遥测',
      `已连接，等待首帧 ${TELEMETRY_ROBOT_PROFILES[sim.model].label} 数据`,
    );
  });
  currentSocket.addEventListener('message', (event) => {
    if (socket === currentSocket) handleMessage(event);
  });
  currentSocket.addEventListener('error', () => {
    if (socket === currentSocket) fail('WebSocket 连接失败');
  });
  currentSocket.addEventListener('close', (event) => {
    if (socket !== currentSocket) return;
    socket = null;
    window.clearInterval(watchdog);
    watchdog = 0;
    restoreLocalMode();
    setStatus(
      'offline',
      '真机已断开',
      `连接关闭${event.reason ? `：${event.reason}` : ''}`,
    );
  });
}

function disconnect() {
  stopSocket();
  setStatus('offline', '真机未连接', '已恢复本地模型验收模式');
  connectButton.hidden = false;
  disconnectButton.hidden = true;
}

endpointInput.value = storedEndpoint(window.__q1OfficialSim?.model || 'q1');
openButton.addEventListener('click', () => {
  endpointInput.value = storedEndpoint(window.__q1OfficialSim?.model || 'q1');
  dialog.showModal();
  endpointInput.focus();
  endpointInput.select();
});
connectButton.addEventListener('click', connect);
disconnectButton.addEventListener('click', disconnect);
closeButtons.forEach((button) => button.addEventListener('click', () => dialog.close()));
dialog.addEventListener('close', () => {
  if (disconnectButton.hidden) restoreLocalMode();
});
window.addEventListener('beforeunload', stopSocket);
modelPicker.addEventListener('change', () => {
  if (!live) endpointInput.value = storedEndpoint(modelPicker.value);
});

document.documentElement.dataset.telemetryProtocol = String(TELEMETRY_PROTOCOL_VERSION);
