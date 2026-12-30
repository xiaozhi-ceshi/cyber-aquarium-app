/* ============================================================
   赛博鱼缸 APP · 交互逻辑（BLE + PWA）
   协议：Nordic UART Service，JSON 文本，ACK 带 id，超时 1.5s 重试 1 次
   ============================================================ */
(() => {
  'use strict';

  const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // 手机写
  const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // 设备通知
  const DEVICE_NAME = 'CyberAquarium';
  const FW_VERSION = 'v1.5.0';

  const $ = (id) => document.getElementById(id);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pad2 = (n) => String(n).padStart(2, '0');
  const nowStr = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };

  // ---------------- 常量 ----------------
  const SWATCHES = [
    ['#FFD9A0', '暖白'], ['#FFFFFF', '冷白'], ['#00E5FF', '霓虹青'], ['#8A5CFF', '电子紫'],
    ['#FF3D81', '警示粉'], ['#39FF88', '荧光绿'], ['#FFB347', '琥珀'], ['#7FD8FF', '冰蓝'],
  ];
  const LIGHT_MODES = ['常亮', '呼吸', '流光', '随鱼', '关闭'];
  const SCENES = [
    { id: 'deep_silent', name: '深海静默', desc: '青 · 慢 · 静', c1: '#0B2E3F', c2: '#00E5FF', params: { color: '#00E5FF', bright: 55, lightMode: 0, speed: 0.6, fish: 6, bubble: 1, wave: 1 } },
    { id: 'neon_party', name: '霓虹派对', desc: '紫 · 快 · 闹', c1: '#2A1052', c2: '#8A5CFF', params: { color: '#8A5CFF', bright: 92, lightMode: 2, speed: 1.4, fish: 9, bubble: 1, wave: 1 } },
    { id: 'cyber_storm', name: '赛博风暴', desc: '粉 · 极速', c1: '#3B0B24', c2: '#FF3D81', params: { color: '#FF3D81', bright: 85, lightMode: 3, speed: 1.8, fish: 8, bubble: 1, wave: 1 } },
    { id: 'feeding', name: '喂食时间', desc: '暖 · 撒食', c1: '#4A2E0F', c2: '#FFD166', params: { color: '#FFD9A0', bright: 85, lightMode: 0, speed: 1.0, fish: 6, bubble: 1, wave: 1 } },
    { id: 'night', name: '夜间模式', desc: '暗 · 低亮', c1: '#0A1420', c2: '#3D5A80', params: { color: '#3D5A80', bright: 22, lightMode: 0, speed: 0.5, fish: 6, bubble: 0, wave: 0 } },
  ];

  // ---------------- 状态 ----------------
  const state = {
    connected: false, device: null, rxChar: null, txChar: null,
    reconnecting: false, reconnectTimer: null, reconnectAttempt: 0,
    tab: 'home',
    // 设备状态（默认值）
    mode: 1, sleep: false, wifi: false, ip: '', rssi: 0,
    light: { color: '#FFD9A0', bright: 80, mode: 0 },
    speed: 1.0, fish: 6, bubble: true, wave: true,
    scene: 'deep_silent', calibrated: true, calibTime: '',
    gesture: { shake: true, tilt: true, face: true }, sens: 0.40,
    tiltX: 0, tiltY: 0,
    sensor: { ax: 0, ay: 0, az: 1, gx: 0, gy: 0, gz: 0, shake: 0 },
    dragging: { bright: false, speed: false, sens: false },
  };
  const previewState = { color: state.light.color, bright: state.light.bright, speed: 1.0, fish: 6, bubble: true, wave: true, scene: 'deep_silent', flakes: [], flashT: 0 };

  // ---------------- 工具 ----------------
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function swatchName(hex) {
    const f = SWATCHES.find((s) => s[0].toLowerCase() === (hex || '').toLowerCase());
    return f ? f[1] : hex;
  }
  function sceneName(id) {
    const s = SCENES.find((x) => x.id === id) || loadCustomScenes().find((x) => x.id === id);
    return s ? s.name : (id === 'custom' ? '自定义' : '未知场景');
  }
  function loadCustomScenes() { try { return JSON.parse(localStorage.getItem('aq_custom_scenes') || '[]'); } catch { return []; } }
  function saveCustomScenes(list) { localStorage.setItem('aq_custom_scenes', JSON.stringify(list)); }
  function loadFavs() { try { return JSON.parse(localStorage.getItem('aq_fav_scenes') || '[]'); } catch { return []; } }
  function saveFavs(list) { localStorage.setItem('aq_fav_scenes', JSON.stringify(list)); }

  // 日志
  const logs = [];
  function log(text, cls = '') {
    logs.push({ t: nowStr(), text, cls });
    if (logs.length > 500) logs.shift();
    const el = $('logCount');
    if (el) el.textContent = `${logs.length} 条 ›`;
  }

  // Toast
  let toastTimer = null;
  function toast(msg, err = false, ms = 2200) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('err', err);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  // 震动反馈（可用则触发）
  function haptic(ms = 12) { try { navigator.vibrate && navigator.vibrate(ms); } catch {} }

  // ---------------- 弹窗 / 抽屉 ----------------
  function closeModal() { $('modalRoot').innerHTML = ''; }

  function showDialog({ title, text, danger = false, okText = '确定', cancelText = '取消', onOk, okDanger = false }) {
    const root = $('modalRoot');
    root.innerHTML = `
      <div class="modal-mask" id="dlgMask">
        <div class="dialog ${danger ? 'dialog-danger' : ''}">
          <h3>${title}</h3>
          <p>${text || ''}</p>
          <div class="dialog-actions">
            <button class="btn btn-secondary" id="dlgCancel">${cancelText}</button>
            <button class="btn ${okDanger || danger ? 'btn-danger' : 'btn-primary'}" id="dlgOk">${okText}</button>
          </div>
        </div>
      </div>`;
    $('dlgCancel').onclick = closeModal;
    $('dlgMask').onclick = (e) => { if (e.target.id === 'dlgMask') closeModal(); };
    $('dlgOk').onclick = async () => { if (onOk) await onOk(); };
    return { okBtn: $('dlgOk'), cancelBtn: $('dlgCancel') };
  }

  function showSheet(html) {
    const root = $('modalRoot');
    root.innerHTML = `<div class="sheet-mask" id="sheetMask"><div class="sheet"><div class="sheet-handle"></div>${html}</div></div>`;
    $('sheetMask').onclick = (e) => { if (e.target.id === 'sheetMask') closeModal(); };
    return root.querySelector('.sheet');
  }

  // ---------------- 命令通道（ACK / 超时 / 重试） ----------------
  let seq = 1;
  const pending = new Map();
  const lastPayload = {}; // cmdKey -> payload（供失败重试）

  function setCmdState(cmdKey, s, text) {
    document.querySelectorAll(`.cmd-state[data-cmd="${cmdKey}"]`).forEach((el) => {
      el.className = 'cmd-state' + (s ? ' ' + s : '');
      el.textContent = text || '';
      el.onclick = null;
      if (s === 'failed') {
        el.onclick = () => {
          const p = lastPayload[cmdKey];
          if (p) { setCmdState(cmdKey, 'sending', '发送中'); sendCmd(p, cmdKey); }
        };
      }
    });
  }

  function sendCmd(payload, cmdKey, timeout = 1500) {
    return new Promise((resolve) => {
      if (!state.connected || !state.rxChar) { resolve({ ok: false, err: 'offline' }); return; }
      const id = seq++;
      const body = JSON.stringify({ ...payload, id });
      const entry = { id, cmdKey, body, tries: 0, timer: null, resolve, timeout };
      pending.set(id, entry);
      lastPayload[cmdKey] = payload;
      if (cmdKey) setCmdState(cmdKey, 'sending', '发送中');
      dispatch(entry);
    });
  }

  function dispatch(entry) {
    entry.tries++;
    entry.timer = setTimeout(() => {
      if (!pending.has(entry.id)) return;
      if (entry.tries < 2) { dispatch(entry); return; }
      pending.delete(entry.id);
      log(`✗ ${entry.cmdKey || 'cmd'} 超时`, 'err');
      if (entry.cmdKey) setCmdState(entry.cmdKey, 'failed', '! 失败 重试');
      entry.resolve({ ok: false, err: 'timeout' });
    }, entry.timeout);
    const bytes = enc.encode(entry.body);
    const p = state.rxChar.writeValueWithResponse
      ? state.rxChar.writeValueWithResponse(bytes)
      : state.rxChar.writeValue(bytes);
    p.catch((e) => {
      log(`写入失败: ${e.message}`, 'err');
      clearTimeout(entry.timer);
      if (pending.has(entry.id)) {
        pending.delete(entry.id);
        if (entry.cmdKey) setCmdState(entry.cmdKey, 'failed', '! 失败 重试');
        entry.resolve({ ok: false, err: 'write' });
      }
    });
  }

  function resolveAck(msg) {
    if (msg.id == null) return false;
    const entry = pending.get(msg.id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pending.delete(entry.id);
    const ok = !!msg.ok;
    if (entry.cmdKey) {
      if (ok) {
        setCmdState(entry.cmdKey, 'success', '✓ 已生效');
        setTimeout(() => { if (!pendingForCmd(entry.cmdKey)) setCmdState(entry.cmdKey, '', ''); }, 1400);
      } else {
        setCmdState(entry.cmdKey, 'failed', '! 失败 重试');
      }
    }
    log(`${ok ? '✓' : '✗'} ${entry.cmdKey || 'cmd'} ${ok ? 'ACK' : (msg.err || 'FAIL')}`, ok ? 'ok' : 'err');
    entry.resolve(msg);
    return true;
  }
  function pendingForCmd(cmdKey) {
    for (const e of pending.values()) if (e.cmdKey === cmdKey) return true;
    return false;
  }

  // ---------------- BLE 连接 ----------------
  const ble = navigator.bluetooth;

  async function scanAndConnect() {
    if (!ble) { $('onbHint').textContent = '当前浏览器不支持 Web Bluetooth，请用安卓 Chrome 打开'; return; }
    try {
      log('请求蓝牙设备…');
      const device = await ble.requestDevice({ filters: [{ name: DEVICE_NAME }], optionalServices: [NUS_SERVICE] });
      state.device = device;
      device.addEventListener('gattserverdisconnected', onGattDisconnected);
      showStep2();
      await connectGatt(device, true);
    } catch (e) {
      log(`扫描取消/失败: ${e.message}`, 'err');
      if (e.name === 'NotFoundError') toast('已取消选择设备');
      else toast('连接失败：' + (e.message || e), true);
      $('onbRetryBtn').classList.remove('hidden');
    }
  }

  function showStep2() {
    $('onbStep1').classList.add('hidden');
    $('onbStep2').classList.remove('hidden');
    setStep(1, 'run'); setStep(2, ''); setStep(3, '');
    $('onbRetryBtn').classList.add('hidden');
    $('onbStep2Hint').textContent = '正在建立连接…';
  }
  function setStep(n, cls) {
    const row = document.querySelector(`.step-row[data-step="${n}"]`);
    const ico = $('stepIco' + n);
    if (!row) return;
    row.classList.remove('done', 'fail');
    if (cls) row.classList.add(cls);
    ico.textContent = cls === 'done' ? '✓' : cls === 'fail' ? '✗' : cls === 'run' ? '◌' : '○';
  }

  async function connectGatt(device, viaOnboarding) {
    try {
      if (viaOnboarding) { setStep(1, 'done'); setStep(2, 'run'); }
      const server = await device.gatt.connect();
      if (viaOnboarding) { setStep(2, 'done'); setStep(3, 'run'); }
      const service = await server.getPrimaryService(NUS_SERVICE);
      state.rxChar = await service.getCharacteristic(NUS_RX);
      state.txChar = await service.getCharacteristic(NUS_TX);
      state.txChar.addEventListener('characteristicvaluechanged', onNotify);
      await state.txChar.startNotifications();
      if (viaOnboarding) setStep(3, 'done');

      state.connected = true;
      state.reconnectAttempt = 0;
      clearTimeout(state.reconnectTimer);
      log('BLE 已连接');
      enterApp();
      $('onbStep2Hint').textContent = '连接成功';
      setTimeout(() => sendCmd({ cmd: 'status' }, null, 2000), 200);
    } catch (e) {
      log(`GATT 连接失败: ${e.message}`, 'err');
      if (viaOnboarding) {
        setStep(2, 'fail');
        $('onbStep2Hint').textContent = '连接失败：' + (e.message || '请重试');
        $('onbRetryBtn').classList.remove('hidden');
      }
      state.connected = false;
    }
  }

  function onGattDisconnected() {
    if (!state.connected) return;
    state.connected = false;
    pending.forEach((e) => { clearTimeout(e.timer); e.resolve({ ok: false, err: 'offline' }); });
    pending.clear();
    log('BLE 连接断开', 'err');
    setOfflineUI();
    if (state.tab === 'sensor') stopStream();
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (state.reconnectAttempt >= 5) {
      $('obText').textContent = '设备已离线 · 请点击重连';
      return;
    }
    const delay = Math.min(15000, 1000 * Math.pow(2, state.reconnectAttempt));
    state.reconnectAttempt++;
    $('obText').textContent = `设备已离线 · ${Math.ceil(delay / 1000)} 秒后自动重连…`;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(() => tryReconnect(true), delay);
  }

  async function tryReconnect(silent) {
    if (state.connected) return;
    if (!state.device || !state.device.gatt) {
      if (!silent) scanAndConnect();
      return;
    }
    try {
      $('obText').textContent = '正在重连…';
      const server = await state.device.gatt.connect();
      const service = await server.getPrimaryService(NUS_SERVICE);
      state.rxChar = await service.getCharacteristic(NUS_RX);
      state.txChar = await service.getCharacteristic(NUS_TX);
      state.txChar.removeEventListener('characteristicvaluechanged', onNotify);
      state.txChar.addEventListener('characteristicvaluechanged', onNotify);
      await state.txChar.startNotifications();
      state.connected = true;
      state.reconnectAttempt = 0;
      clearTimeout(state.reconnectTimer);
      log('BLE 已重新连接');
      showOnlineUI();
      setTimeout(() => sendCmd({ cmd: 'status' }, null, 2000), 150);
    } catch (e) {
      log(`重连失败: ${e.message}`, 'err');
      scheduleReconnect();
    }
  }

  // ---------------- 界面切换 ----------------
  function enterApp() {
    $('onboarding').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('offlineBanner').classList.add('hidden');
    $('app').classList.remove('offline');
    updateConnIndicators(true);
    onTabShown();
  }

  function setOfflineUI() {
    $('app').classList.add('offline');
    $('offlineBanner').classList.remove('hidden');
    $('offlineBanner').classList.remove('ok');
    $('obText').textContent = '设备已离线 · 正在重连…';
    $('obReconnect').textContent = '重连';
    $('livePill').classList.add('off'); $('liveText').textContent = '离线';
    updateConnIndicators(false);
    document.querySelectorAll('.btn, .chip, .quick-card, .scene-card').forEach((b) => { if (!b.classList.contains('ob-btn')) b.setAttribute('disabled', ''); });
  }

  function showOnlineUI() {
    $('app').classList.remove('offline');
    $('offlineBanner').classList.remove('hidden');
    $('offlineBanner').classList.add('ok');
    $('offlineBanner').querySelector('.ob-ico').textContent = '✓';
    $('obText').textContent = '已重新连接';
    $('obReconnect').classList.add('hidden');
    $('livePill').classList.remove('off'); $('liveText').textContent = 'LIVE';
    updateConnIndicators(true);
    document.querySelectorAll('[disabled]').forEach((b) => b.removeAttribute('disabled'));
    setTimeout(() => {
      $('offlineBanner').classList.add('hidden');
      $('offlineBanner').classList.remove('ok');
      $('offlineBanner').querySelector('.ob-ico').textContent = '⚠';
      $('obReconnect').classList.remove('hidden');
    }, 1500);
  }

  function updateConnIndicators(on) {
    $('sbDot').classList.toggle('off', !on);
    $('sbBle').classList.toggle('on', on);
    $('sbWifi').classList.toggle('on', on && state.wifi);
    $('bleStateText').textContent = on ? '已连接' : '已断开';
    $('wifiStateText').textContent = on && state.wifi ? `已连接 ${state.ip || ''}` : '未连接 · 去配网';
    if (!on) { $('sbSub').textContent = 'CyberAquarium · 离线'; }
    else { $('sbSub').textContent = `CyberAquarium · ${FW_VERSION}`; }
  }

  // ---------------- 收到通知 ----------------
  let lastSensorPaint = 0;
  function onNotify(ev) {
    const text = dec.decode(ev.target.value);
    let d;
    try { d = JSON.parse(text); } catch { return; }

    if (d.ack) { resolveAck(d); if (d.ok && d.version) { $('otaText').textContent = `当前 ${d.version} · 已最新`; } }

    if (d.status) applyStatus(d.status);

    if (d.sensor) {
      const s = d.sensor;
      const arr = [s.ax, s.ay, s.az, s.gx, s.gy, s.gz, s.tiltX, s.tiltY, s.shake];
      updateSensor(arr);
      return;
    }

    if (d.calib) handleCalibMsg(d.calib);

    // 兼容扁平状态
    if (d.mode !== undefined && !d.status) applyStatus(d);
  }

  function applyStatus(s) {
    state.mode = s.mode ?? state.mode;
    state.sleep = !!s.sleep;
    state.wifi = !!s.wifi;
    state.ip = s.ip || '';
    state.rssi = s.rssi || 0;
    state.tiltX = s.tiltX ?? state.tiltX;
    state.tiltY = s.tiltY ?? state.tiltY;

    if (s.bright !== undefined) state.light.bright = s.bright;
    if (s.lcol) state.light.color = s.lcol;
    if (s.lmode !== undefined) state.light.mode = s.lmode;
    if (s.speed !== undefined) state.speed = s.speed;
    if (s.fish !== undefined) state.fish = s.fish;
    if (s.bubble !== undefined) state.bubble = !!s.bubble;
    if (s.wave !== undefined) state.wave = !!s.wave;
    if (s.scene) state.scene = s.scene;
    if (s.calib !== undefined) {
      if (!state.calibrated && s.calib) {}
      state.calibrated = !!s.calib;
    }
    if (s.gs !== undefined) state.gesture.shake = !!s.gs;
    if (s.gt !== undefined) state.gesture.tilt = !!s.gt;
    if (s.gf !== undefined) state.gesture.face = !!s.gf;
    if (s.sens !== undefined) state.sens = s.sens;

    renderStatus(s);
  }

  function renderStatus(s) {
    // 顶栏
    $('sbWifi').classList.toggle('on', state.wifi);
    $('infoRssi').textContent = state.wifi ? `${state.rssi} dBm` : '离线';
    $('setIp').textContent = state.wifi ? (state.ip || '--') : '未联网';

    // 首页预览参数
    $('pvScene').textContent = sceneName(state.scene);
    $('pvParams').textContent = `灯 ${state.light.bright}% · ${state.fish} 条鱼`;
    $('qLightVal').textContent = `${swatchName(state.light.color)} · ${state.light.bright}%`;
    $('qSceneVal').textContent = sceneName(state.scene);
    $('qSensorVal').textContent = `倾斜 ${Math.round((Math.abs(state.tiltX) + Math.abs(state.tiltY)) * 45)}°`;

    // 翻肚告警
    const belly = s.bellyUp || 0;
    $('bellyAlert').classList.toggle('hidden', belly === 0);
    if (belly > 0) $('bellyText').textContent = `有 ${belly} 条鱼吃撑翻肚了 · 约 7 秒后恢复`;

    // 控制页回显（拖动中不覆盖用户输入）
    if (!state.dragging.bright) { $('brightSlider').value = state.light.bright; $('brightVal').textContent = state.light.bright + '%'; paintSlider($('brightSlider')); }
    if (!state.dragging.speed) { $('speedSlider').value = state.speed; $('speedVal').textContent = Number(state.speed).toFixed(1) + '×'; paintSlider($('speedSlider')); }
    document.querySelectorAll('#swatches .swatch').forEach((el) => el.classList.toggle('active', el.dataset.color.toLowerCase() === state.light.color.toLowerCase()));
    document.querySelectorAll('#lightModes .chip').forEach((el) => el.classList.toggle('active', Number(el.dataset.v) === state.light.mode));
    $('fishVal').textContent = state.fish + ' 条';
    $('bubbleSw').checked = state.bubble;
    $('waveSw').checked = state.wave;

    // 传感器设置回显
    if (!state.dragging.sens) { $('sensSlider').value = state.sens; $('sensVal').textContent = Number(state.sens).toFixed(2) + ' g'; paintSlider($('sensSlider')); }
    $('gShake').checked = state.gesture.shake;
    $('gTilt').checked = state.gesture.tilt;
    $('gFace').checked = state.gesture.face;

    // 校准状态
    if (!calib.active) {
      const cs = $('calibStatus');
      cs.textContent = state.calibrated ? '已校准' : '未校准';
      cs.className = 'calib-status' + (state.calibrated ? ' ok' : ' warn');
      $('calibSub').textContent = state.calibrated ? (state.calibTime ? `上次校准 ${state.calibTime}` : '传感器中位姿态已记录') : '将鱼缸平放后开始校准';
    }

    // 场景页高亮
    renderSceneActive();

    // 预演参数同步
    previewState.color = state.light.color;
    previewState.bright = state.light.bright;
    previewState.speed = state.speed;
    previewState.fish = state.fish;
    previewState.bubble = state.bubble;
    previewState.wave = state.wave;
    previewState.scene = state.scene;
  }

  function paintSlider(el) {
    const min = Number(el.min), max = Number(el.max), v = Number(el.value);
    el.style.setProperty('--pct', ((v - min) / (max - min) * 100) + '%');
  }

  // ---------------- 传感器 ----------------
  const sensorPrev = {};
  function updateSensor(arr) {
    const [ax, ay, az, gx, gy, gz, tiltX, tiltY, shake] = arr;
    state.sensor = { ax, ay, az, gx, gy, gz, shake };
    state.tiltX = tiltX; state.tiltY = tiltY;
    const now = performance.now();
    if (now - lastSensorPaint < 60) return; // 限帧防刷屏（UI 约 16Hz 上限）
    lastSensorPaint = now;

    setAxis('ax', ax); setAxis('ay', ay); setAxis('az', az);
    setAxis('gx', gx); setAxis('gy', gy); setAxis('gz', gz);
    $('pitchVal').textContent = (tiltY * 45).toFixed(1) + '°';
    $('rollVal').textContent = (tiltX * 45).toFixed(1) + '°';
    $('shakeVal').textContent = Number(shake).toFixed(2) + ' g';
    renderShakeBar(shake);
    drawLevel(tiltX, tiltY);

    $('qSensorVal').textContent = `倾斜 ${Math.round((Math.abs(tiltX) + Math.abs(tiltY)) * 45)}°`;
  }

  function setAxis(key, val) {
    const el = $(key + 'Val');
    if (!el) return;
    const v = Number(val) || 0;
    el.textContent = (v >= 0 ? '+' : '') + v.toFixed(2);
    const prev = sensorPrev[key];
    if (prev !== undefined) {
      const d = v - prev;
      const ar = $(key + 'Arrow');
      if (ar) ar.textContent = d > 0.005 ? '▲' : d < -0.005 ? '▼' : '';
    }
    sensorPrev[key] = v;
  }

  const levelCanvas = $('levelCanvas');
  function drawLevel(tx, ty) {
    const ctx = levelCanvas.getContext('2d');
    const W = levelCanvas.width, c = W / 2, R = W / 2 - 14;
    ctx.clearRect(0, 0, W, W);
    // 外环
    ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,229,255,0.35)'; ctx.lineWidth = 3; ctx.stroke();
    // 内圈
    ctx.beginPath(); ctx.arc(c, c, R * 0.62, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(159,182,204,0.18)'; ctx.lineWidth = 2; ctx.stroke();
    // 十字
    ctx.strokeStyle = 'rgba(159,182,204,0.25)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(c - R, c); ctx.lineTo(c + R, c); ctx.moveTo(c, c - R); ctx.lineTo(c, c + R); ctx.stroke();
    // 小球
    const maxOff = R * 0.6;
    const bx = c + clamp(tx, -1, 1) * maxOff;
    const by = c + clamp(ty, -1, 1) * maxOff;
    const g = ctx.createRadialGradient(bx - 8, by - 8, 2, bx, by, 28);
    g.addColorStop(0, '#9FF4FF'); g.addColorStop(0.5, '#00E5FF'); g.addColorStop(1, '#8A5CFF');
    ctx.beginPath(); ctx.arc(bx, by, 26, 0, Math.PI * 2);
    ctx.fillStyle = g; ctx.shadowColor = 'rgba(0,229,255,0.6)'; ctx.shadowBlur = 16; ctx.fill();
    ctx.shadowBlur = 0;
    // 球心高光
    ctx.beginPath(); ctx.arc(bx - 8, by - 8, 5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fill();
  }

  function renderShakeBar(shake) {
    const bars = document.querySelectorAll('#shakeBar i');
    const v = clamp(Number(shake) || 0, 0, 1);
    const lit = Math.round(v * 8);
    bars.forEach((b, i) => {
      b.className = i < lit ? (i >= 6 ? 'high' : i >= 4 ? 'mid' : 'on') : '';
    });
  }

  // ---------------- 传感器流开关 ----------------
  let streamOn = false;
  function startStream() {
    if (streamOn || !state.connected) return;
    streamOn = true;
    sendCmd({ cmd: 'stream', on: 1 }, null);
    $('sensorRate').textContent = '10Hz 实时';
  }
  function stopStream() {
    if (!streamOn) return;
    streamOn = false;
    if (state.connected) sendCmd({ cmd: 'stream', on: 0 }, null);
    $('sensorRate').textContent = '10Hz';
  }

  // ---------------- 预览 Canvas（128×128 像素动画） ----------------
  const pc = $('previewCanvas');
  const pctx = pc.getContext('2d');
  pctx.imageSmoothingEnabled = false;
  const fishList = Array.from({ length: 12 }, (_, i) => ({
    x: 20 + i * 9, y: 30 + (i * 13) % 55, dir: i % 2 ? -1 : 1,
    phase: i * 1.37, type: i % 5, speed: 10 + (i * 3) % 8,
  }));
  const PALETTE = [
    ['#FF7418', '#D6480E', '#FFBA78', '#FA5C16'], // 小丑鱼
    ['#2C70E8', '#163EA2', '#7AB6FF', '#FFD038'], // 蓝吊
    ['#FFCE36', '#E09616', '#FFF098', '#FCB022'], // 小黄鱼
    ['#48DAFF', '#1676B6', '#D6F6FF', '#FF4056'], // 霓虹灯鱼
    ['#CC78F2', '#843EB8', '#EEC0FF', '#F482D2'], // 紫粉鱼
  ];
  const bubblesP = Array.from({ length: 10 }, (_, i) => ({ x: 10 + (i * 37) % 108, y: (i * 23) % 120, spd: 8 + (i % 4) * 3 }));
  const weedsP = [16, 55, 104];

  function drawPreview(t) {
    const W = 128, H = 128;
    const st = previewState;
    const [lr, lg, lb] = hexToRgb(st.color);
    const bright = clamp(st.bright / 100, 0.08, 1) * (state.sleep ? 0.05 : 1);
    const { speed } = st;

    // 背景：深水渐变 + 灯光色
    for (let y = 0; y < H; y++) {
      const k = y / (H - 1);
      const r = Math.round((6 + lr * 0.10 * (1 - k)) * bright);
      const g = Math.round((28 + 36 * (1 - k) + lg * 0.14 * (1 - k)) * bright);
      const b = Math.round((48 + 50 * (1 - k) + lb * 0.18 * (1 - k)) * bright);
      pctx.fillStyle = `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
      pctx.fillRect(0, y, W, 1);
    }
    // 赛博风暴闪电
    if (st.scene === 'cyber_storm') {
      if ((t % 3.2) < 0.09 && Math.random() < 0.5) {
        pctx.fillStyle = 'rgba(255,220,255,0.35)'; pctx.fillRect(0, 0, W, H);
      }
    }
    // 水波光柱
    if (st.wave) {
      for (let r = 0; r < 3; r++) {
        const topX = 24 + r * 34 + Math.sin(t * 0.5 * speed + r * 1.1) * 6;
        pctx.fillStyle = `rgba(${lr},${lg},${lb},${0.05 * bright + 0.02})`;
        for (let y = 0; y < 70; y++) pctx.fillRect(Math.round(topX - y * 0.42), y, 2, 1);
      }
    }
    // 沙底
    const sandBase = 112;
    for (let x = 0; x < W; x++) {
      const top = Math.round(sandBase + 2.2 * Math.sin(x * 0.12) + 1.1 * Math.sin(x * 0.31 + 1.3));
      pctx.fillStyle = `rgb(${Math.round(120 * bright + 10)},${Math.round(100 * bright + 8)},${Math.round(62 * bright + 5)})`;
      pctx.fillRect(x, top, 1, H - top);
    }
    // 水草
    weedsP.forEach((bx, k) => {
      const h = 14 + k * 5;
      for (let i = 0; i < h; i += 4) {
        const sway = Math.sin(t * 1.1 * speed + k * 1.5 + i * 0.3) * (0.4 + i * 0.12) + state.tiltX * i * 0.25;
        const x = Math.round(bx + sway);
        const col = i % 8 === 0 ? `rgb(${Math.round(30*bright+8)},${Math.round(130*bright+14)},${Math.round(80*bright+10)})` : `rgb(${Math.round(38*bright+8)},${Math.round(150*bright+14)},${Math.round(96*bright+10)})`;
        pctx.fillStyle = col;
        pctx.fillRect(x, sandBase + 2 - i - 4, 3, 5);
      }
    });
    // 气泡
    if (st.bubble) {
      bubblesP.forEach((b, i) => {
        const y = 124 - ((t * b.spd * speed + i * 17) % 120);
        const x = Math.round(b.x + Math.sin(t * 2 + i) * 1.6);
        pctx.fillStyle = 'rgba(150,225,240,0.8)';
        pctx.fillRect(x, y, 2, 2);
      });
    }
    // 鱼群
    const n = clamp(st.fish, 1, 12);
    for (let i = 0; i < n; i++) {
      const f = fishList[i];
      const pal = PALETTE[f.type];
      // 游动位置
      const swimX = ((f.x + t * f.speed * speed * f.dir) % (W + 40) + (W + 40)) % (W + 40) - 20;
      const y = f.y + Math.sin(t * 1.3 * speed + f.phase) * 6 + state.tiltY * 14;
      const cx = Math.round(swimX), cy = Math.round(clamp(y, 14, 100));
      const rx = 6, ry = 3.4;
      // 尾巴
      pctx.fillStyle = pal[3];
      const tx = cx - f.dir * (rx + 1);
      pctx.fillRect(tx, cy - 2, 3, 4);
      // 身体
      pctx.fillStyle = pal[0];
      for (let dy = -3; dy <= 3; dy++) {
        const hw = Math.round(rx * Math.sqrt(Math.max(0, 1 - (dy * dy) / (ry * ry))));
        pctx.fillRect(cx - hw, cy + dy, hw * 2 + 1, 1);
      }
      // 背部深色 & 腹部亮色
      pctx.fillStyle = pal[1]; pctx.fillRect(cx - 3, cy - 3, 6, 1);
      pctx.fillStyle = pal[2]; pctx.fillRect(cx - 3, cy + 3, 6, 1);
      // 眼睛
      pctx.fillStyle = '#fff'; pctx.fillRect(cx + f.dir * 4, cy - 1, 2, 2);
      pctx.fillStyle = '#0A0C16'; pctx.fillRect(cx + f.dir * 4 + (f.dir > 0 ? 1 : 0), cy - 1, 1, 1);
    }
    // 鱼食
    const nowMs = performance.now();
    st.flakes = st.flakes.filter((fl) => nowMs - fl.born < 6000);
    st.flakes.forEach((fl) => {
      const age = (nowMs - fl.born) / 1000;
      const y = 8 + age * 14;
      pctx.fillStyle = '#FFC65C';
      pctx.fillRect(Math.round(fl.x + Math.sin(age * 3 + fl.x) * 1.2), Math.round(Math.min(y, 108)), 2, 2);
    });
  }

  let previewRAF = 0, lastPreview = 0;
  function previewLoop(ts) {
    previewRAF = requestAnimationFrame(previewLoop);
    if (ts - lastPreview < 66) return; // ~15fps，省电且足够流畅
    lastPreview = ts;
    if ($('app').classList.contains('hidden')) return;
    drawPreview(ts / 1000);
    if (!$('fullscreenPreview')) return;
  }

  function feedFlakes(n = 5) {
    const now = performance.now();
    for (let i = 0; i < n; i++) {
      previewState.flakes.push({ x: Math.round(18 + Math.random() * 92), born: now + i * 100 });
    }
  }

  // ---------------- 全屏放大预览 ----------------
  function openFullscreenPreview() {
    let scale = 2;
    const root = $('modalRoot');
    const render = () => {
      const size = Math.min(window.innerWidth - 32, Math.round(window.innerHeight * 0.62));
      const px = 128 * scale; // 整数倍像素
      const cssSize = Math.min(size, px);
      root.innerHTML = `
        <div class="fullscreen-preview" id="fullscreenPreview">
          <div class="tech-label" style="color:var(--primary)">PREVIEW · 128×128 · ${scale}×</div>
          <canvas id="bigCanvas" width="${px}" height="${px}" style="width:${cssSize}px;height:${cssSize}px"></canvas>
          <div class="fp-scale">
            ${[2, 3, 4].map((s) => `<button class="chip ${s === scale ? 'active' : ''}" data-s="${s}">${s}×</button>`).join('')}
          </div>
          <button class="fp-close" id="fpClose">关闭预览</button>
        </div>`;
      const big = $('bigCanvas');
      const bctx = big.getContext('2d');
      bctx.imageSmoothingEnabled = false;
      const paint = () => { if (!document.getElementById('bigCanvas')) return; bctx.drawImage(pc, 0, 0, 128, 128, 0, 0, px, px); requestAnimationFrame(paint); };
      requestAnimationFrame(paint);
      root.querySelectorAll('.fp-scale .chip').forEach((b) => b.onclick = () => { scale = Number(b.dataset.s); render(); });
      $('fpClose').onclick = closeModal;
    };
    render();
    haptic(15);
  }

  // ---------------- Tab 切换 ----------------
  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + tab));
    $('pages').scrollTop = 0;
    onTabShown();
  }
  function onTabShown() {
    if (state.tab === 'sensor' && state.connected) startStream();
    else if (state.tab !== 'sensor') stopStream();
    if (state.tab === 'control' && state.connected) ensureControls();
  }
  function ensureControls() {
    document.querySelectorAll('.slider').forEach(paintSlider);
  }

  // ---------------- 控制页事件 ----------------
  function initControls() {
    // 色块
    const wrap = $('swatches');
    wrap.innerHTML = SWATCHES.map(([c, n]) => `<button class="swatch" data-color="${c}" title="${n}" style="background:${c}"></button>`).join('');
    wrap.querySelectorAll('.swatch').forEach((el) => {
      el.onclick = async () => {
        state.light.color = el.dataset.color;
        renderSwatches();
        const r = await sendCmd({ cmd: 'light', color: el.dataset.color }, 'light');
        if (r.ok) toast(`灯光已切换：${swatchName(el.dataset.color)}`);
        else toast('灯光设置失败，请重试', true);
      };
    });

    // 亮度
    const bs = $('brightSlider');
    bs.addEventListener('input', () => {
      state.dragging.bright = true;
      const v = Number(bs.value);
      $('brightVal').textContent = v + '%';
      paintSlider(bs);
      state.light.bright = v;
      throttleLightPreview(v);
    });
    bs.addEventListener('change', async () => {
      state.dragging.bright = false;
      const v = Number(bs.value);
      const r = await sendCmd({ cmd: 'light', bright: v }, 'light');
      if (!r.ok) {
        bs.value = state.light.bright; $('brightVal').textContent = state.light.bright + '%'; paintSlider(bs);
        toast('亮度设置失败，已恢复', true);
      }
    });

    // 灯光模式
    document.querySelectorAll('#lightModes .chip').forEach((el) => {
      el.onclick = async () => {
        const m = Number(el.dataset.v);
        const r = await sendCmd({ cmd: 'light', mode: m }, 'light');
        if (r.ok) {
          state.light.mode = m;
          document.querySelectorAll('#lightModes .chip').forEach((c) => c.classList.toggle('active', Number(c.dataset.v) === m));
          toast('灯光模式：' + LIGHT_MODES[m]);
          bs.disabled = (m === 4);
        } else toast('模式切换失败', true);
      };
    });

    // 速度
    const ss = $('speedSlider');
    ss.addEventListener('input', () => {
      state.dragging.speed = true;
      const v = Number(ss.value);
      $('speedVal').textContent = v.toFixed(1) + '×';
      paintSlider(ss);
      state.speed = v;
      throttleSpeedPreview(v);
    });
    ss.addEventListener('change', async () => {
      state.dragging.speed = false;
      const v = Number(ss.value);
      const r = await sendCmd({ cmd: 'anim', speed: v }, 'anim');
      if (!r.ok) { toast('速度设置失败', true); }
    });

    // 鱼群数量
    $('fishMinus').onclick = () => changeFish(-1);
    $('fishPlus').onclick = () => changeFish(1);

    // 气泡 / 水波
    $('bubbleSw').onchange = async (e) => {
      const on = e.target.checked;
      const r = await sendCmd({ cmd: 'fx', bubble: on ? 1 : 0 }, 'anim');
      if (r.ok) { state.bubble = on; toast(on ? '气泡已开启' : '气泡已关闭'); } else { e.target.checked = !on; toast('设置失败', true); }
    };
    $('waveSw').onchange = async (e) => {
      const on = e.target.checked;
      const r = await sendCmd({ cmd: 'fx', wave: on ? 1 : 0 }, 'anim');
      if (r.ok) { state.wave = on; toast(on ? '水波已开启' : '水波已关闭'); } else { e.target.checked = !on; toast('设置失败', true); }
    };

    // 喂食
    $('feedBtn').onclick = feedFlow;
    $('qFeed').onclick = feedFlow;
  }

  function renderSwatches() {
    document.querySelectorAll('#swatches .swatch').forEach((el) => el.classList.toggle('active', el.dataset.color.toLowerCase() === state.light.color.toLowerCase()));
  }

  let lightTimer = null;
  function throttleLightPreview(bright) {
    if (lightTimer) return;
    lightTimer = setTimeout(() => { lightTimer = null; if (state.connected) sendCmd({ cmd: 'light', bright }, null, 1200); }, 100);
  }
  let speedTimer = null;
  function throttleSpeedPreview(speed) {
    if (speedTimer) return;
    speedTimer = setTimeout(() => { speedTimer = null; if (state.connected) sendCmd({ cmd: 'anim', speed }, null, 1200); }, 100);
  }

  async function changeFish(delta) {
    const next = clamp(state.fish + delta, 1, 12);
    if (next === state.fish) return;
    const prev = state.fish;
    state.fish = next;
    $('fishVal').textContent = next + ' 条';
    const r = await sendCmd({ cmd: 'fish', count: next }, 'anim');
    if (!r.ok) { state.fish = prev; $('fishVal').textContent = prev + ' 条'; toast('调整鱼群失败', true); }
    else toast(`鱼群数量：${next} 条`);
  }

  function feedFlow() {
    if (!state.connected) return;
    const dlg = showDialog({
      title: '撒 5 粒鱼食？',
      text: `当前鱼群 ${state.fish} 条。连续撒食可能让鱼吃撑翻肚（约 7 秒后自行恢复）。`,
      okText: '确认撒食',
      okDanger: true,
      cancelText: '取消',
      onOk: async () => {
        dlg.okBtn.textContent = '发送中…';
        dlg.okBtn.classList.add('sending');
        dlg.cancelBtn.disabled = true;
        const r = await sendCmd({ cmd: 'feed', n: 5 }, 'feed');
        if (r.ok) {
          closeModal();
          feedFlakes(5);
          toast('已撒下 5 粒鱼食');
        } else {
          dlg.okBtn.textContent = '重试';
          dlg.okBtn.classList.remove('sending');
          dlg.cancelBtn.disabled = false;
          dlg.okBtn.onclick = () => feedFlow();
        }
      },
    });
  }

  // ---------------- 场景页 ----------------
  let activeSceneId = 'deep_silent';
  function renderScenes() {
    const favs = loadFavs();
    const custom = loadCustomScenes();
    const all = [...SCENES, ...custom];
    const favList = all.filter((s) => favs.includes(s.id));
    $('favSection').classList.toggle('hidden', favList.length === 0);
    $('favGrid').innerHTML = favList.map((s) => sceneCardHTML(s, true)).join('');
    $('sceneGrid').innerHTML = all.map((s) => sceneCardHTML(s, false)).join('') +
      `<button class="scene-card add-card" id="addSceneCard"><span>＋</span><span>新建场景</span></button>`;
    bindSceneEvents();
    renderSceneActive();
  }

  function sceneCardHTML(s, isFav) {
    const thr = `background:linear-gradient(135deg, ${s.c1 || '#0B2E3F'}, ${s.c2 || '#00E5FF'})`;
    return `
      <button class="scene-card" data-scene="${s.id}">
        <span class="scene-thumb" style="${thr}"></span>
        <span class="scene-badge hidden">✓ 使用中</span>
        <span class="scene-star ${isFav ? 'on' : ''}" data-star="${s.id}">${isFav ? '★' : '☆'}</span>
        <span class="scene-info">
          <span class="scene-title">${s.name}</span>
          <span class="scene-desc">${s.desc || '自定义'}</span>
        </span>
      </button>`;
  }

  function bindSceneEvents() {
    document.querySelectorAll('.scene-card[data-scene]').forEach((card) => {
      card.onclick = async (e) => {
        if (e.target.dataset.star) return;
        const id = card.dataset.scene;
        const custom = loadCustomScenes().find((x) => x.id === id);
        if (custom) await applyCustomScene(custom);
        else await applyScene(id);
      };
      // 长按收藏
      let pressT = null;
      card.addEventListener('touchstart', () => { pressT = setTimeout(() => toggleFav(card.dataset.scene), 500); }, { passive: true });
      card.addEventListener('touchend', () => clearTimeout(pressT));
      card.addEventListener('touchmove', () => clearTimeout(pressT));
    });
    document.querySelectorAll('.scene-star').forEach((star) => {
      star.onclick = (e) => { e.stopPropagation(); toggleFav(star.dataset.star); };
    });
    const add = $('addSceneCard');
    if (add) add.onclick = openAddScene;
  }

  function toggleFav(id) {
    let favs = loadFavs();
    if (favs.includes(id)) favs = favs.filter((x) => x !== id);
    else favs.push(id);
    saveFavs(favs);
    haptic(8);
    renderScenes();
    toast(favs.includes(id) ? '已加入收藏' : '已取消收藏');
  }

  function renderSceneActive() {
    document.querySelectorAll('.scene-card[data-scene]').forEach((card) => {
      const on = card.dataset.scene === activeSceneId;
      card.classList.toggle('in-use', on);
      const badge = card.querySelector('.scene-badge');
      if (badge) badge.classList.toggle('hidden', !on);
    });
  }

  async function applyScene(id) {
    if (!state.connected) return;
    const sc = SCENES.find((x) => x.id === id);
    if (!sc) return;
    const r = await sendCmd({ cmd: 'scene', id }, 'scene');
    if (r.ok) {
      activeSceneId = id;
      state.scene = id;
      // 本地同步参数
      state.light.color = sc.params.color; state.light.bright = sc.params.bright; state.light.mode = sc.params.lightMode;
      state.speed = sc.params.speed; state.fish = sc.params.fish; state.bubble = !!sc.params.bubble; state.wave = !!sc.params.wave;
      renderSceneActive();
      renderStatus({});
      haptic(15);
      toast(`已应用 · ${sc.name}`);
    } else {
      toast('场景应用失败 · 点击重试', true);
    }
  }

  async function applyCustomScene(cs) {
    activeSceneId = cs.id;
    state.scene = cs.id;
    renderSceneActive();
    const p = cs.params || {};
    await sendCmd({ cmd: 'light', color: p.color, bright: p.bright, mode: p.lightMode }, 'scene');
    await sendCmd({ cmd: 'anim', speed: p.speed }, 'scene');
    await sendCmd({ cmd: 'fish', count: p.fish }, 'scene');
    await sendCmd({ cmd: 'fx', bubble: p.bubble ? 1 : 0, wave: p.wave ? 1 : 0 }, 'scene');
    toast(`已应用 · ${cs.name}`);
  }

  function openAddScene() {
    const sheet = showSheet(`
      <h3>新建自定义场景</h3>
      <div class="sheet-body">
        <p>将以当前控制参数（灯光、速度、鱼群数量等）保存为一个场景。</p>
        <label class="field-label">场景名称</label>
        <input class="input" id="newSceneName" maxlength="10" placeholder="例如：周末模式" />
        <div class="dialog-actions" style="margin-top:18px">
          <button class="btn btn-secondary" id="newSceneCancel">取消</button>
          <button class="btn btn-primary" id="newSceneSave">保存场景</button>
        </div>
      </div>`);
    sheet.querySelector('#newSceneCancel').onclick = closeModal;
    sheet.querySelector('#newSceneSave').onclick = () => {
      const name = sheet.querySelector('#newSceneName').value.trim() || '我的场景';
      const params = { color: state.light.color, bright: state.light.bright, lightMode: state.light.mode, speed: state.speed, fish: state.fish, bubble: state.bubble ? 1 : 0, wave: state.wave ? 1 : 0 };
      const c2 = state.light.color;
      const list = loadCustomScenes();
      list.push({ id: 'custom_' + Date.now(), name, desc: '自定义', c1: '#101A2C', c2, params });
      saveCustomScenes(list);
      closeModal();
      renderScenes();
      toast(`已保存场景：${name}`);
    };
  }

  // ---------------- 校准 ----------------
  const calib = { active: false, progress: 0 };
  function openCalibSheet() {
    const sheet = showSheet(`
      <h3>传感器校准</h3>
      <div class="sheet-body">
        <p class="calib-step active" id="cs1">① 将鱼缸平放在桌面，保持静止</p>
        <p class="calib-step" id="cs2">② 点击开始，不要触碰设备约 3 秒</p>
        <p class="calib-step" id="cs3">③ 校准完成，自动记录新的中位姿态</p>
        <div class="progress-track"><div class="progress-fill" id="calibFill"></div></div>
        <p class="calib-step" id="calibMsg">准备就绪</p>
        <div class="dialog-actions">
          <button class="btn btn-secondary" id="calibCancel">关闭</button>
          <button class="btn btn-primary" id="calibStart">开始校准</button>
        </div>
      </div>`);
    sheet.querySelector('#calibCancel').onclick = () => { if (calib.active) cancelCalib(); closeModal(); };
    sheet.querySelector('#calibStart').onclick = () => startCalib(sheet);
  }

  function startCalib(sheet) {
    if (!state.connected) return;
    calib.active = true; calib.progress = 0;
    sheet.querySelector('#calibStart').textContent = '校准中…';
    sheet.querySelector('#calibStart').disabled = true;
    sheet.querySelector('#cs1').className = 'calib-step done';
    sheet.querySelector('#cs2').className = 'calib-step active';
    sheet.querySelector('#calibMsg').textContent = '正在采集姿态数据，请勿移动设备…';
    $('calibStatus').textContent = '校准中…';
    $('calibStatus').className = 'calib-status warn';
    sendCmd({ cmd: 'calib', action: 'start' }, null, 2000).then((r) => {
      if (!r.ok && calib.active) calibFail(sheet, '设备未响应，请重试');
    });
  }

  function handleCalibMsg(c) {
    if (!calib.active) return;
    const sheet = document.querySelector('.sheet');
    if (c.state === 'running') {
      calib.progress = c.progress || 0;
      if (sheet) $('calibFill') && ($('calibFill').style.width = calib.progress + '%');
    } else if (c.state === 'done') {
      calib.active = false;
      state.calibrated = true;
      state.calibTime = '刚刚';
      if (sheet) {
        $('calibFill') && ($('calibFill').style.width = '100%');
        $('calibFill') && $('calibFill').classList.add('done');
        $('cs2').className = 'calib-step done';
        $('cs3').className = 'calib-step active';
        $('calibMsg').textContent = '✓ 校准完成';
        $('calibMsg').style.color = 'var(--success)';
        const btn = $('calibStart');
        btn.disabled = false; btn.textContent = '完成';
        btn.onclick = () => closeModal();
        $('calibCancel').textContent = '关闭';
        $('calibCancel').onclick = () => closeModal();
      }
      $('calibStatus').textContent = '已校准';
      $('calibStatus').className = 'calib-status ok';
      $('calibSub').textContent = '上次校准 刚刚';
      toast('校准完成');
      haptic(20);
    } else if (c.state === 'fail') {
      calibFail(sheet, '校准失败：设备移动或超时');
    }
  }

  function calibFail(sheet, msg) {
    calib.active = false;
    const s = sheet || document.querySelector('.sheet');
    if (s) {
      $('calibMsg').textContent = msg;
      $('calibMsg').style.color = 'var(--danger)';
      const btn = $('calibStart');
      btn.disabled = false; btn.textContent = '重试'; btn.onclick = () => startCalib(s);
      $('cs2').className = 'calib-step';
    }
    $('calibStatus').textContent = '未校准';
    $('calibStatus').className = 'calib-status warn';
    toast(msg, true);
  }

  function cancelCalib() {
    calib.active = false;
    sendCmd({ cmd: 'calib', action: 'cancel' }, null, 1000);
  }

  // ---------------- 设置页 ----------------
  function openWifiSheet() {
    if (!state.connected) return;
    const sheet = showSheet(`
      <h3>WiFi 配网</h3>
      <div class="sheet-body">
        <p>输入家中 <b>2.4GHz</b> WiFi（ESP32 不支持 5GHz），设备联网后才能拉取天气并 NTP 校时。</p>
        <label class="field-label">WiFi 名称（SSID）</label>
        <input class="input" id="wifiSsid" placeholder="例如：D202" value="" />
        <label class="field-label">密码</label>
        <input class="input" id="wifiPass" type="password" placeholder="WiFi 密码" value="" />
        <p class="calib-step" id="wifiMsg" style="margin-top:10px"></p>
        <div class="dialog-actions">
          <button class="btn btn-secondary" id="wifiCancel">取消</button>
          <button class="btn btn-primary" id="wifiSend">开始配网</button>
        </div>
      </div>`);
    sheet.querySelector('#wifiCancel').onclick = closeModal;
    sheet.querySelector('#wifiSend').onclick = async () => {
      const ssid = sheet.querySelector('#wifiSsid').value.trim();
      const pass = sheet.querySelector('#wifiPass').value;
      if (!ssid) { sheet.querySelector('#wifiMsg').textContent = '请填写 WiFi 名称'; return; }
      sheet.querySelector('#wifiMsg').textContent = '发送凭据中…';
      const r = await sendCmd({ cmd: 'wifi', ssid, pass }, null, 2500);
      if (r.ok) sheet.querySelector('#wifiMsg').textContent = '已发送，等待设备联网…';
      else sheet.querySelector('#wifiMsg').textContent = '当前固件未开放 APP 配网：请在固件顶部 WIFI_SSID / WIFI_PASS 中填写后重新烧录。';
    };
  }

  async function checkOta() {
    if (!state.connected) return;
    toast('正在检查更新…');
    const r = await sendCmd({ cmd: 'ota', action: 'check' }, null, 2000);
    if (r.ok) {
      showDialog({ title: '固件更新', text: `当前版本：${r.version || FW_VERSION}\n最新版本：${r.latest || FW_VERSION}\n\n已是最新版本，无需升级。`, okText: '知道了', cancelText: '关闭' });
    } else {
      showDialog({ title: '检查更新失败', text: '未能获取版本信息，请确认连接后重试。', okText: '重试', cancelText: '关闭', onOk: () => { closeModal(); checkOta(); } });
    }
  }

  function openLogs() {
    const html = logs.length ? logs.map((l) => `<div class="${l.cls}">[${l.t}] ${escapeHtml(l.text)}</div>`).join('') : '暂无日志';
    const sheet = showSheet(`
      <h3>运行日志</h3>
      <div class="log-view" id="logView">${html}</div>
      <div class="dialog-actions">
        <button class="btn btn-secondary" id="logCopy">复制</button>
        <button class="btn btn-primary" id="logExport">导出 txt</button>
      </div>`);
    sheet.querySelector('#logView').scrollTop = 999999;
    const text = logs.map((l) => `[${l.t}] ${l.text}`).join('\n');
    sheet.querySelector('#logCopy').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('已复制日志'); } catch { toast('复制失败', true); } };
    sheet.querySelector('#logExport').onclick = () => {
      const blob = new Blob([text], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `cyber-aquarium-log-${Date.now()}.txt`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('日志已导出');
    };
  }

  function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function factoryReset() {
    showDialog({
      title: '恢复出厂设置？',
      text: '将清除设备内保存的镜像/背景/场景等设置并重启，此操作不可撤销。',
      danger: true, okText: '确认重置', okDanger: true,
      onOk: async () => {
        const r = await sendCmd({ cmd: 'factory' }, null, 2000);
        closeModal();
        if (r.ok) { toast('已恢复出厂设置，设备正在重启'); }
        else toast('恢复失败，请重试', true);
      },
    });
  }

  // ---------------- 初始化绑定 ----------------
  function init() {
    // 引导页
    $('scanBtn').onclick = scanAndConnect;
    $('onbRetryBtn').onclick = () => { $('onbStep2').classList.add('hidden'); $('onbStep1').classList.remove('hidden'); scanAndConnect(); };

    // 底部导航
    document.querySelectorAll('.nav-item').forEach((b) => b.onclick = () => switchTab(b.dataset.tab));

    // 离线横幅重连
    $('obReconnect').onclick = () => tryReconnect(false);

    // 首页快捷卡
    $('qLight').onclick = () => switchTab('control');
    $('qScene').onclick = () => switchTab('scene');
    $('qSensor').onclick = () => switchTab('sensor');
    $('zoomBtn').addEventListener('mousedown', (e) => e.stopPropagation());
    $('zoomBtn').addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    $('zoomBtn').onclick = (e) => { e.stopPropagation(); openFullscreenPreview(); };
    // 长按预览放大
    let pressTimer = null;
    $('previewFrame').addEventListener('touchstart', () => { pressTimer = setTimeout(openFullscreenPreview, 300); }, { passive: true });
    $('previewFrame').addEventListener('touchend', () => clearTimeout(pressTimer));
    $('previewFrame').addEventListener('touchmove', () => clearTimeout(pressTimer));
    $('previewFrame').addEventListener('mousedown', () => { pressTimer = setTimeout(openFullscreenPreview, 300); });
    $('previewFrame').addEventListener('mouseup', () => clearTimeout(pressTimer));

    // 传感器页
    $('calibBtn').onclick = openCalibSheet;
    const sens = $('sensSlider');
    sens.addEventListener('input', () => {
      state.dragging.sens = true;
      $('sensVal').textContent = Number(sens.value).toFixed(2) + ' g';
      paintSlider(sens);
      state.sens = Number(sens.value);
    });
    sens.addEventListener('change', async () => {
      state.dragging.sens = false;
      const v = Number(sens.value);
      sendCmd({ cmd: 'sens', value: v }, null, 1000);
    });
    document.querySelectorAll('#gShake,#gTilt,#gFace').forEach((sw) => {
      sw.onchange = async () => {
        const r = await sendCmd({ cmd: 'gesture', shake: $('gShake').checked ? 1 : 0, tilt: $('gTilt').checked ? 1 : 0, face: $('gFace').checked ? 1 : 0 }, null, 1200);
        if (!r.ok) toast('手势映射设置失败', true);
      };
    });

    // 场景页
    $('addSceneBtn').onclick = openAddScene;

    // 设置页
    $('wifiCard').onclick = openWifiSheet;
    $('bleCard').onclick = () => { if (state.connected) { showDialog({ title: '断开蓝牙连接？', text: '断开后需重新扫描设备连接。', okText: '断开', okDanger: true, onOk: () => { closeModal(); if (state.device) state.device.gatt.disconnect(); } }); } else tryReconnect(false); };
    $('otaRow').onclick = checkOta;
    $('logRow').onclick = openLogs;
    $('factoryRow').onclick = factoryReset;

    // 控件初始化
    initControls();
    renderScenes();
    ensureControls();
    $('infoVer').textContent = FW_VERSION;
    $('setVer').textContent = FW_VERSION;

    // 预览动画启动
    previewRAF = requestAnimationFrame(previewLoop);
    drawLevel(0, 0);
  }

  // Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
