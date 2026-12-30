/* 赛博鱼缸 APP · 逻辑层（Web Bluetooth + 像素预览模拟） */
(() => {
  'use strict';

  /* ================= 常量与工具 ================= */
  const UUID_SERVICE = 0x00FF;
  const UUID_RX = 0xFF01;
  const UUID_TX = 0xFF02;
  const DEVICE_NAME_PREFIX = 'CyberAquarium';
  const ACK_TIMEOUT = 1500;
  const ACK_RETRY = 1;
  const SENSOR_HZ = 10;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r1 = (v) => Math.round(v * 10) / 10;
  const pad2 = (n) => String(n).padStart(2, '0');
  const hexToRgb = (hex) => { const h = hex.replace('#', ''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; };
  const rgba = (hex, a) => { const [r, g, b] = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; };

  function toast(msg, isErr = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  const logs = [];
  function log(msg, cls = '') { logs.push({ t: new Date(), msg, cls }); if (logs.length > 200) logs.shift(); const c = $('#logCount'); if (c) c.textContent = logs.length + ' 条 ›'; }

  /* ================= 状态 ================= */
  const state = {
    connected: false, reconnecting: false,
    device: null, rx: null, tx: null,
    deviceState: { mode: 0, sleep: 0, wifi: 0, ip: '--', rssi: 0, tiltX: 0, tiltY: 0, bellyUp: 0, uptime: 0, bright: 80, lcol: '#FFB84D', lmode: 0, speed: 1, fish: 6, bubble: 1, wave: 1, scene: 'deep_silent', calib: 0, gs: 1, gt: 1, gf: 1, sens: 0.4 },
    sensor: { ax: 0, ay: 0, az: 1, gx: 0, gy: 0, gz: 0, tiltX: 0, tiltY: 0, shake: 0 },
    lastSensorTs: 0,
    effect: { shake: 1, tilt: 1, face: 1 },
    calib: { running: false, progress: 0 },
    ackWaiters: new Map(),
    seq: 100,
    favorite: {},
    customScenes: [],
  };

  /* ================= 场景预设（与固件一致） ================= */
  const SCENE_PRESETS = [
    { id: 'deep_silent', name: '深海静默', desc: '冷蓝 · 低速 · 低亮度', color: '#00B8FF', bright: 45, speed: 0.6, fish: 8, bubble: 1, wave: 1, scene: 'deep_silent', lmode: 0 },
    { id: 'neon_party', name: '霓虹派对', desc: '粉紫流光 · 高亮 · 全速', color: '#FF3D81', bright: 100, speed: 1.5, fish: 10, bubble: 1, wave: 1, scene: 'neon_party', lmode: 2 },
    { id: 'cyber_storm', name: '赛博风暴', desc: '紫电 · 高速 · 强水波', color: '#8A5CFF', bright: 85, speed: 2.0, fish: 12, bubble: 1, wave: 1, scene: 'cyber_storm', lmode: 3 },
    { id: 'feeding', name: '喂食时间', desc: '暖黄 · 中速 · 聚鱼', color: '#FFD166', bright: 70, speed: 1.2, fish: 9, bubble: 0, wave: 0, scene: 'feeding', lmode: 0 },
    { id: 'night', name: '夜间模式', desc: '深海蓝 · 淡光慢摇', color: '#3D5AFE', bright: 20, speed: 0.5, fish: 6, bubble: 1, wave: 1, scene: 'night', lmode: 1 },
  ];
  const LIGHT_COLORS = [
    { hex: '#FFB84D', name: '暖白' }, { hex: '#00E5FF', name: '冰蓝' }, { hex: '#8A5CFF', name: '霓虹紫' },
    { hex: '#FF3D81', name: '霓虹粉' }, { hex: '#39FF88', name: '荧光绿' }, { hex: '#FFFFFF', name: '月光白' },
  ];
  const LIGHT_MODES = ['常亮', '呼吸', '流光', '随鱼', '关闭'];

  function sceneById(id) { return SCENE_PRESETS.find((s) => s.id === id) || null; }
  function customById(id) { return state.customScenes.find((s) => s.id === id) || null; }
  function allScenes() { return [...SCENE_PRESETS, ...state.customScenes]; }
  function loadFav() { try { const f = JSON.parse(localStorage.getItem('ca_fav') || '{}'); state.favorite = f && typeof f === 'object' ? f : {}; } catch { state.favorite = {}; } }
  function saveFav() { localStorage.setItem('ca_fav', JSON.stringify(state.favorite)); }
  function loadCustom() { try { const c = JSON.parse(localStorage.getItem('ca_custom') || '[]'); state.customScenes = Array.isArray(c) ? c : []; } catch { state.customScenes = []; } }
  function saveCustom() { localStorage.setItem('ca_custom', JSON.stringify(state.customScenes)); }

  /* ================= 设备端预览模拟（128×128 像素动画） ================= */
  const preview = {
    ctx: null, fish: [], bubbles: [], foods: [], awake: false, lastMode: 0, t: 0,
    init() {
      this.ctx = $('#previewCanvas').getContext('2d');
      this.ctx.imageSmoothingEnabled = false;
      for (let i = 0; i < 12; i++) this.fish.push({ phase: (i / 12) * Math.PI * 2, speed: 0.35 + (i % 3) * 0.12, y: 26 + (i % 5) * 12, amp: 8 + (i % 4) * 3, color: ['#00E5FF', '#FF3D81', '#39FF88', '#FFD166', '#8A5CFF'][i % 5] });
    },
  };

  function renderPreview(now) {
    if (!preview.ctx) return;
    const ctx = preview.ctx;
    const st = state.deviceState;
    const dt = Math.min(0.05, (now - (preview.t || now)) / 1000);
    preview.t = now;
    const asleep = !!st.sleep || !state.connected;
    const w = 128, h = 128;
    ctx.fillStyle = '#030810';
    ctx.fillRect(0, 0, w, h);
    if (asleep) {
      ctx.fillStyle = '#1B2A3A'; ctx.font = '9px monospace'; ctx.textAlign = 'center';
      ctx.fillText(state.connected ? 'SLEEP' : 'OFFLINE', 64, 66);
      return;
    }
    const speed = st.speed || 1;
    const light = st.lmode === 4 ? 0.25 : clamp((st.bright || 0) / 100, 0.15, 1);
    const scene = st.scene || 'deep_silent';

    // 背景（根据场景色调）
    const g = ctx.createLinearGradient(0, 0, 0, h);
    const tint = scene === 'neon_party' ? '#1A0A2E' : scene === 'cyber_storm' ? '#120A2E' : scene === 'feeding' ? '#0A1A2E' : scene === 'night' ? '#020A1A' : '#04121F';
    g.addColorStop(0, tint);
    g.addColorStop(1, '#02060C');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

    // 灯光色斑
    const lc = st.lcol || '#00B8FF';
    ctx.globalAlpha = 0.16 * light;
    ctx.fillStyle = lc;
    ctx.beginPath(); ctx.arc(64, 10, 70, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    // 水波
    if (st.wave) {
      ctx.strokeStyle = rgba(lc, 0.22); ctx.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 4) {
          const y = 10 + i * 5 + Math.sin(x * 0.09 + now * 0.002 * speed + i) * 2;
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    // 气泡
    if (st.bubble) {
      const bs = state.sensor.shake || 0;
      if (preview.bubbles.length < 14 && Math.random() < 0.08 * speed * (1 + bs * 1.5)) preview.bubbles.push({ x: 12 + Math.random() * 104, y: 126, r: 1 + Math.random() * 2, v: 10 + Math.random() * 14 });
      ctx.fillStyle = 'rgba(160,230,255,0.55)';
      for (const b of preview.bubbles) { b.y -= b.v * dt * speed; b.x += Math.sin(now * 0.004 + b.y * 0.2) * 6 * dt; ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill(); }
      preview.bubbles = preview.bubbles.filter((b) => b.y > 8);
    } else preview.bubbles.length = 0;

    // 鱼群
    const tiltX = state.sensor.tiltX || 0, tiltY = state.sensor.tiltY || 0;
    const count = clamp(st.fish || 6, 1, 12);
    const fx = state.effect.tilt ? tiltX * 0.18 : 0, fy = state.effect.tilt ? -tiltY * 0.18 : 0;
    for (let i = 0; i < count; i++) {
      const f = preview.fish[i];
      f.phase += dt * f.speed * speed;
      const cx = 64 + fx, cy = 66 + fy;
      const x = cx + Math.cos(f.phase) * 34;
      const y = cy + Math.sin(f.phase * 1.7 + f.y) * 16;
      const dir = Math.sin(f.phase) < 0 ? -1 : 1;
      let col = f.color;
      if (scene === 'deep_silent') col = '#00B8FF';
      else if (scene === 'neon_party') col = ['#FF3D81', '#8A5CFF', '#00E5FF'][i % 3];
      else if (scene === 'cyber_storm') col = ['#8A5CFF', '#00E5FF'][i % 2];
      else if (scene === 'feeding') col = ['#FFD166', '#FF9F43'][i % 2];
      else if (scene === 'night') col = '#3D5AFE';
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.55 + 0.45 * light;
      ctx.fillRect(Math.round(x) - 3, Math.round(y) - 2, 6, 4);
      ctx.fillStyle = '#fff';
      ctx.fillRect(Math.round(x) + (dir > 0 ? 2 : -3), Math.round(y) - 2, 1, 1);
      ctx.fillRect(Math.round(x) + (dir > 0 ? -4 : 4), Math.round(y) - 1, 2, 2);
      ctx.globalAlpha = 1;
    }

    // 鱼食
    if (preview.foods.length) {
      ctx.fillStyle = '#FFD166';
      for (const fd of preview.foods) {
        fd.y += fd.v * dt; fd.v = Math.min(26, fd.v + 18 * dt);
        ctx.fillRect(Math.round(fd.x), Math.round(fd.y), 2, 2);
        if (fd.y > 110) fd.y = 110;
      }
      for (const fd of preview.foods) { for (const f of preview.fish) { const d = Math.hypot(fd.x - 64, fd.y - 66); fd.x += (fd.x - 64) * 0.001; } }
      if (preview.foods.every((fd) => now - fd.born > 6000)) preview.foods.length = 0;
    }
  }

  /* ================= BLE ================= */
  const ble = {
    supported() { return 'bluetooth' in navigator; },
    async connect() {
      if (!this.supported()) throw new Error('当前浏览器不支持 Web Bluetooth，请使用安卓 Chrome');
      const device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: DEVICE_NAME_PREFIX }], optionalServices: [UUID_SERVICE] });
      device.addEventListener('gattserverdisconnected', onDisconnected);
      state.device = device;
      await this.attach(device);
    },
    async attach(device) {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(UUID_SERVICE);
      const rx = await service.getCharacteristic(UUID_RX);
      const tx = await service.getCharacteristic(UUID_TX);
      tx.addEventListener('characteristicvaluechanged', onNotify);
      await tx.startNotifications();
      state.rx = rx; state.tx = tx;
    },
    async send(obj) {
      if (!state.connected || !state.rx) throw new Error('未连接');
      const data = new TextEncoder().encode(JSON.stringify(obj));
      await state.rx.writeValue(data);
    },
    disconnect() { try { state.device && state.device.gatt && state.device.gatt.connected && state.device.gatt.disconnect(); } catch (e) {} },
  };

  function onNotify(e) {
    const v = e.target.value;
    let text = '';
    try { text = new TextDecoder().decode(v); } catch (err) { return; }
    text.split('\n').forEach((line) => {
      line = line.trim();
      if (!line) return;
      let obj; try { obj = JSON.parse(line); } catch { return; }
      handleMessage(obj);
    });
  }

  function handleMessage(obj) {
    if (obj.ack) {
      const id = obj.id;
      const w = state.ackWaiters.get(id);
      if (w) {
        state.ackWaiters.delete(id);
        if (obj.ok) w.resolve(obj); else w.reject(obj);
      }
      log(`ACK ${obj.ack} ok=${obj.ok}` + (obj.err ? ` err=${obj.err}` : ''), obj.ok ? 'ok' : 'err');
      if (obj.ack === 'ota' && obj.version) { $('#otaText').textContent = '当前 ' + obj.version + (obj.latest ? ' · 最新' + obj.latest : '') + ' ›'; }
      return;
    }
    if (obj.sensor) {
      const s = obj.sensor;
      state.sensor = { ax: s.ax || 0, ay: s.ay || 0, az: s.az || 0, gx: s.gx || 0, gy: s.gy || 0, gz: s.gz || 0, tiltX: s.tiltX || 0, tiltY: s.tiltY || 0, shake: s.shake || 0 };
      state.lastSensorTs = performance.now();
      return;
    }
    if (obj.calib) {
      state.calib.running = obj.calib.state === 'running';
      state.calib.progress = obj.calib.progress || 0;
      updateCalibUI(obj.calib.state, obj.calib.progress || 0);
      return;
    }
    if (obj.mode !== undefined || obj.rssi !== undefined) {
      Object.assign(state.deviceState, obj);
      state.lastSensorTs = performance.now();
      if (!state.connected) return;
      syncUIFromState();
    }
  }

  function onConnected() {
    state.connected = true;
    state.reconnecting = false;
    $('#app').classList.remove('offline');
    $('#offlineBanner').classList.add('hidden');
    $('#onboarding').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#sbDot').classList.remove('off');
    $('#livePill').classList.remove('off');
    $('#liveText').textContent = 'LIVE';
    log('设备已连接', 'ok');
    sendCommand('status', {}).catch(() => {});
    sendStream(true);
    setInterval(() => { if (state.connected) sendCommand('status', {}).catch(() => {}); }, 3000);
  }

  function onDisconnected() {
    state.connected = false;
    state.rx = null; state.tx = null;
    state.ackWaiters.forEach((w) => w.reject({ err: 'disconnected' }));
    state.ackWaiters.clear();
    $('#app').classList.add('offline');
    const ob = $('#offlineBanner');
    ob.classList.remove('hidden', 'ok');
    $('#obText').textContent = '设备已离线 · 控制已暂停';
    $('#sbDot').classList.add('off');
    $('#livePill').classList.add('off');
    $('#liveText').textContent = 'OFFLINE';
    log('设备断开连接', 'err');
    setBusy(true);
  }

  function setBusy(busy) {
    $$('#pages input, #pages button').forEach((el) => {
      if (el.id === 'obReconnect' || el.closest('.preview-overlay')) return;
      if (busy) { el.dataset._dis = el.disabled ? '1' : '0'; el.disabled = true; }
      else if (el.dataset._dis === '0') el.disabled = false;
    });
  }

  /* ================= 指令 ACK 机制 ================= */
  function sendCommand(cmd, payload = {}, opts = {}) {
    const id = ++state.seq;
    const msg = Object.assign({ cmd, id }, payload);
    const retry = opts.retry ?? ACK_RETRY;
    const cmdLabel = opts.label || cmd;
    setCmdState(cmdLabel, 'sending');
    return new Promise((resolve, reject) => {
      let done = false;
      const attempt = async (left) => {
        if (done) return;
        if (!state.connected) { done = true; setCmdState(cmdLabel, 'failed'); reject({ err: 'offline' }); return; }
        try { await ble.send(msg); } catch (err) { if (left > 0 && state.connected) return attempt(left - 1); done = true; setCmdState(cmdLabel, 'failed'); reject(err); return; }
        const timer = setTimeout(() => {
          if (done) return;
          if (left > 0 && state.connected) { attempt(left - 1); return; }
          done = true;
          state.ackWaiters.delete(id);
          setCmdState(cmdLabel, 'failed');
          reject({ err: 'timeout' });
        }, ACK_TIMEOUT + (opts.timeout || 0));
        state.ackWaiters.set(id, {
          resolve: (o) => { clearTimeout(timer); done = true; setCmdState(cmdLabel, 'success'); log(`CMD ${cmd} ✓`, 'ok'); resolve(o); },
          reject: (o) => { clearTimeout(timer); done = true; setCmdState(cmdLabel, 'failed'); log(`CMD ${cmd} ✗ ${o.err || ''}`, 'err'); reject(o); },
        });
      };
      attempt(retry);
    });
  }

  function setCmdState(cmd, s) {
    $$(`.cmd-state[data-cmd="${cmd}"]`).forEach((el) => {
      el.classList.remove('sending', 'success', 'failed');
      el.textContent = '';
      if (s === 'sending') { el.classList.add('sending'); el.textContent = '发送中'; }
      else if (s === 'success') { el.classList.add('success'); el.textContent = '✓ 已同步'; }
      else if (s === 'failed') { el.classList.add('failed'); el.textContent = '✗ 失败·点此重试'; el.onclick = () => { el.onclick = null; toast('请重新操作'); }; }
    });
  }

  function sendStream(on) { return sendCommand('stream', { on: on ? 1 : 0 }, { label: 'stream' }).catch(() => {}); }
  function sendFeed() { sendCommand('feed', {}, { label: 'feed' }).catch(() => {}); preview.foods.push({ x: 40 + Math.random() * 48, y: 6, v: 14, born: performance.now() }); }

  /* ================= UI 同步 ================= */
  function syncUIFromState() {
    const st = state.deviceState;
    const sc = sceneById(st.scene) || customById(st.scene);
    const sceneName = sc ? sc.name : '自定义';
    $('#pvScene').textContent = sceneName;
    $('#pvParams').textContent = `灯 ${st.bright}% · ${st.fish} 条鱼`;
    $('#qLightVal').textContent = `${colorName(st.lcol)} · ${st.bright}%`;
    $('#qSceneVal').textContent = sceneName;
    const tilts = Math.round(Math.atan2(st.tiltX, st.tiltY) * 180 / Math.PI);
    $('#qSensorVal').textContent = `倾斜 ${tilts}°`;
    $('#bellyAlert').classList.toggle('hidden', !st.bellyUp);
    $('#infoRssi').textContent = st.rssi ? st.rssi + 'dBm' : '--';
    $('#infoVer').textContent = 'v1.5.0';
    $('#setVer').textContent = 'v1.5.0';
    $('#setIp').textContent = st.ip || '--';
    $('#sbBle').classList.toggle('on', state.connected);
    $('#sbWifi').classList.toggle('on', !!st.wifi);
    $('#sbWifi').textContent = st.wifi ? 'WiFi' : 'WiFi'; 
    $('#wifiStateText').textContent = st.wifi ? (st.ip || '已连接') : '未连接';
    $('#bleStateText').textContent = state.connected ? '已连接' : '未连接';
    $('#sbBatt').textContent = st.batt !== undefined ? st.batt : '--';
    // 选择状态
    if (!$('#brightSlider').matches(':active')) { $('#brightSlider').value = st.bright; paintSlider($('#brightSlider')); $('#brightVal').textContent = st.bright + '%'; }
    if (!$('#speedSlider').matches(':active')) { $('#speedSlider').value = st.speed; paintSlider($('#speedSlider')); $('#speedVal').textContent = Number(st.speed).toFixed(1) + '×'; }
    $('#fishVal').textContent = st.fish + ' 条';
    $('#bubbleSw').checked = !!st.bubble;
    $('#waveSw').checked = !!st.wave;
    $('#sensSlider').value = st.sens; paintSlider($('#sensSlider')); $('#sensVal').textContent = Number(st.sens).toFixed(2) + ' g';
    $('#gShake').checked = !!st.gs; $('#gTilt').checked = !!st.gt; $('#gFace').checked = !!st.gf;
    $$('#lightModes .chip').forEach((c) => c.classList.toggle('active', Number(c.dataset.v) === st.lmode));
    $$('#swatches .swatch').forEach((c) => c.classList.toggle('active', c.dataset.hex.toLowerCase() === String(st.lcol).toLowerCase()));
    $$('#sceneGrid .scene-card, #favGrid .scene-card').forEach((c) => c.classList.toggle('in-use', c.dataset.id === st.scene));
    state.effect = { shake: st.gs, tilt: st.gt, face: st.gf };
    updateCalibCard(st.calib);
    paintLevel();
  }

  function colorName(hex) { const c = LIGHT_COLORS.find((x) => x.hex.toLowerCase() === String(hex).toLowerCase()); return c ? c.name : hex; }
  function paintSlider(el) { const min = Number(el.min), max = Number(el.max), v = Number(el.value); el.style.setProperty('--pct', ((v - min) / (max - min)) * 100 + '%'); }

  function renderSensorUI() {
    const s = state.sensor;
    if (document.hidden) return;
    $('#axVal').textContent = r1(s.ax).toFixed(1); $('#ayVal').textContent = r1(s.ay).toFixed(1); $('#azVal').textContent = r1(s.az).toFixed(1);
    $('#gxVal').textContent = r1(s.gx).toFixed(1); $('#gyVal').textContent = r1(s.gy).toFixed(1); $('#gzVal').textContent = r1(s.gz).toFixed(1);
    const pitch = Math.atan2(s.ax, Math.sqrt(s.ay * s.ay + s.az * s.az)) * 180 / Math.PI;
    const roll = Math.atan2(s.ay, Math.sqrt(s.ax * s.ax + s.az * s.az)) * 180 / Math.PI;
    $('#pitchVal').textContent = pitch.toFixed(1) + '°';
    $('#rollVal').textContent = roll.toFixed(1) + '°';
    $('#shakeVal').textContent = (s.shake || 0).toFixed(2);
    const lv = clamp(Math.round((s.shake || 0) * 8), 0, 8);
    $$('#shakeBar i').forEach((b, i) => { b.className = ''; if (i < lv) b.className = i < 3 ? 'on' : i < 6 ? 'mid' : 'high'; });
    setArrow('#axArrow', s.ax); setArrow('#ayArrow', s.ay); setArrow('#azArrow', s.az - 1);
    setArrow('#gxArrow', s.gx); setArrow('#gyArrow', s.gy); setArrow('#gzArrow', s.gz);
    $('#qSensorVal').textContent = `倾斜 ${Math.round(Math.atan2(s.tiltX, s.tiltY) * 180 / Math.PI)}°`;
    paintLevel();
  }
  function setArrow(sel, v) { const el = $(sel); el.textContent = Math.abs(v) < 0.05 ? '·' : v > 0 ? '▲' : '▼'; el.style.color = Math.abs(v) < 0.05 ? '' : v > 0 ? 'var(--success)' : 'var(--danger)'; }

  function paintLevel() {
    const c = $('#levelCanvas'); if (!c) return;
    const ctx = c.getContext('2d');
    const w = c.width, h = c.height; ctx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = 96;
    ctx.strokeStyle = 'rgba(0,229,255,0.35)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,229,255,0.18)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    const s = state.sensor;
    const px = clamp((s.tiltX || 0) * 1.2, -R * 0.8, R * 0.8);
    const py = clamp((s.tiltY || 0) * 1.2, -R * 0.8, R * 0.8);
    const grd = ctx.createRadialGradient(cx + px, cy + py, 2, cx + px, cy + py, 18);
    grd.addColorStop(0, '#EAF6FF'); grd.addColorStop(0.4, '#00E5FF'); grd.addColorStop(1, 'rgba(0,229,255,0)');
    ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(cx + px, cy + py, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#00E5FF'; ctx.beginPath(); ctx.arc(cx + px, cy + py, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(159,182,204,0.8)'; ctx.font = '11px monospace'; ctx.textAlign = 'center'; ctx.fillText('TILT', cx, cy + R + 18 < h ? cy + R + 18 : h - 6);
  }

  function updateCalibCard(cal) {
    const s = $('#calibStatus'), sub = $('#calibSub'), btn = $('#calibBtn');
    if (state.calib.running) { s.textContent = '校准中…'; s.className = 'calib-status'; sub.textContent = '请保持鱼缸静止平放'; btn.textContent = '取消'; }
    else if (cal === 2) { s.textContent = '已完成 ✓'; s.className = 'calib-status ok'; sub.textContent = '零偏已更新并保存'; btn.textContent = '重新校准'; }
    else { s.textContent = '未校准'; s.className = 'calib-status'; sub.textContent = '将鱼缸平放后开始校准'; btn.textContent = '开始校准'; }
  }

  function updateCalibUI(stateStr, progress) {
    const sheet = $('#calibSheet');
    if (stateStr === 'running') {
      if (sheet) { const f = sheet.querySelector('.progress-fill'); if (f) f.style.width = progress + '%'; const t = sheet.querySelector('.calib-pct'); if (t) t.textContent = progress + '%'; }
    } else if (stateStr === 'done') {
      if (sheet) { const f = sheet.querySelector('.progress-fill'); if (f) { f.style.width = '100%'; f.classList.add('done'); } const t = sheet.querySelector('.calib-pct'); if (t) t.textContent = '100%'; }
      toast('校准完成');
      setTimeout(() => closeModal(), 1200);
      updateCalibCard(2);
    } else if (stateStr === 'fail') {
      toast('校准失败，请重试', true);
      updateCalibCard(0);
    }
  }

  /* ================= 弹窗 / 抽屉 ================= */
  function closeModal() { const r = $('#modalRoot'); r.innerHTML = ''; }
  function confirmDialog({ title, text, okText = '确认', cancelText = '取消', danger = false, onOk }) {
    const root = $('#modalRoot');
    root.innerHTML = `
      <div class="modal-mask" id="mask">
        <div class="dialog ${danger ? 'dialog-danger' : ''}" role="dialog">
          <h3>${title}</h3><p>${text}</p>
          <div class="dialog-actions">
            <button class="btn btn-ghost" id="dlgCancel">${cancelText}</button>
            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="dlgOk">${okText}</button>
          </div>
        </div>
      </div>`;
    $('#dlgCancel').onclick = () => closeModal();
    $('#mask').onclick = (e) => { if (e.target.id === 'mask') closeModal(); };
    $('#dlgOk').onclick = async () => {
      const ok = $('#dlgOk'); ok.disabled = true; ok.textContent = '处理中…';
      try { await onOk(); closeModal(); } catch (e) { ok.disabled = false; ok.textContent = okText; toast((e && e.err) || '操作失败', true); }
    };
  }

  function openSheet(html, onMount) {
    const root = $('#modalRoot');
    root.innerHTML = `<div class="sheet-mask" id="sheetMask"><div class="sheet"><div class="sheet-handle"></div>${html}</div></div>`;
    $('#sheetMask').onclick = (e) => { if (e.target.id === 'sheetMask') closeModal(); };
    if (onMount) onMount();
  }

  /* ================= 页面导航 ================= */
  function switchTab(tab) {
    $$('.tab').forEach((t) => t.classList.add('hidden'));
    const el = $('#tab-' + tab); if (el) el.classList.remove('hidden');
    $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.tab === tab));
    $('#pages').scrollTop = 0;
  }

  /* ================= 渲染：色块 / 场景 ================= */
  function renderSwatches() {
    const box = $('#swatches');
    box.innerHTML = LIGHT_COLORS.map((c) => `<button class="swatch" data-hex="${c.hex}" style="background:${c.hex}" aria-label="${c.name}"></button>`).join('');
    box.querySelectorAll('.swatch').forEach((el) => {
      el.onclick = () => { $$('#swatches .swatch').forEach((x) => x.classList.remove('active')); el.classList.add('active'); applyLight({ color: el.dataset.hex }); };
    });
  }

  function sceneCardHtml(s, isCustom) {
    const fav = !!state.favorite[s.id];
    return `<div class="scene-card" data-id="${s.id}">
      <button class="scene-star ${fav ? 'on' : ''}" data-star="${s.id}" aria-label="收藏">★</button>
      ${s.id === state.deviceState.scene ? '<span class="scene-badge">使用中</span>' : ''}
      <div class="scene-thumb" style="background:linear-gradient(135deg, ${s.color}55, #050A12);"></div>
      <div class="scene-info"><div class="scene-title">${s.name}</div><div class="scene-desc">${s.desc || '自定义场景'}</div></div>
    </div>`;
  }
  function renderScenes() {
    const grid = $('#sceneGrid');
    grid.innerHTML = SCENE_PRESETS.map((s) => sceneCardHtml(s)).join('') + state.customScenes.map((s) => sceneCardHtml(s, true)).join('') + `<button class="scene-card add-card" id="addSceneCard"><span>＋</span><span>新建场景</span></button>`;
    const favGrid = $('#favGrid'); const favs = allScenes().filter((s) => state.favorite[s.id]);
    $('#favSection').classList.toggle('hidden', favs.length === 0);
    favGrid.innerHTML = favs.map((s) => `<div class="card scene-mini" data-id="${s.id}" style="display:flex;align-items:center;gap:10px;padding:12px 14px;"><span style="width:14px;height:14px;border-radius:50%;background:${s.color};box-shadow:0 0 8px ${s.color}"></span><span style="flex:1">${s.name}</span><span class="scene-desc">轻点应用</span></div>`).join('');
    favGrid.querySelectorAll('.scene-mini').forEach((el) => { el.onclick = () => applyScene(el.dataset.id); });
    bindSceneCards(grid); bindSceneCards(favGrid, true);
    const add = $('#addSceneCard'); if (add) add.onclick = openCustomSceneSheet;
  }
  function bindSceneCards(root, mini = false) {
    root.querySelectorAll('.scene-card').forEach((card) => {
      if (card.classList.contains('add-card')) return;
      card.onclick = (e) => { if (e.target.dataset.star) return; applyScene(card.dataset.id); };
      const star = card.querySelector('.scene-star');
      if (star) star.onclick = (e) => { e.stopPropagation(); toggleFav(star.dataset.star); };
    });
  }
  function toggleFav(id) { state.favorite[id] = !state.favorite[id]; if (!state.favorite[id]) delete state.favorite[id]; saveFav(); renderScenes(); toast(state.favorite[id] ? '已收藏' : '已取消收藏'); }

  function applyScene(id) {
    const sc = sceneById(id) || customById(id); if (!sc) return;
    const p = { cmd: 'scene', id };
    setCmdState('scene', 'sending');
    sendCommand('scene', { id }, { label: 'scene' }).then(() => {
      state.deviceState.scene = id; state.deviceState.bright = sc.bright; state.deviceState.speed = sc.speed; state.deviceState.fish = sc.fish; state.deviceState.lmode = sc.lmode; state.deviceState.lcol = sc.color;
      if (sc.bubble !== undefined) sendCommand('fx', { bubble: sc.bubble, wave: sc.wave }, { label: 'fx' }).catch(() => {});
      syncUIFromState(); renderScenes();
      toast('已切换：' + sc.name);
    }).catch((e) => toast('场景切换失败', true));
  }

  function openCustomSceneSheet() {
    openSheet(`
      <h3>新建自定义场景</h3>
      <div class="sheet-body">
        <label class="field-label">场景名称</label>
        <input class="input" id="csName" maxlength="10" placeholder="例如：我的极光" value="我的场景" />
        <label class="field-label">灯光颜色</label>
        <input class="input" id="csColor" type="color" value="#00E5FF" style="padding:4px" />
        <label class="field-label">亮度</label>
        <input class="slider" id="csBright" type="range" min="10" max="100" value="70" style="width:100%;margin-top:8px" />
        <label class="field-label">速度</label>
        <input class="slider" id="csSpeed" type="range" min="0.5" max="2" step="0.1" value="1" style="width:100%;margin-top:8px" />
        <div class="dialog-actions">
          <button class="btn btn-ghost" onclick="document.getElementById('modalRoot').innerHTML='';">取消</button>
          <button class="btn btn-primary" id="csSave">保存并应用</button>
        </div>
      </div>`);
    $('#csSave').onclick = () => {
      const name = ($('#csName').value || '我的场景').slice(0, 10);
      const color = $('#csColor').value; const bright = Number($('#csBright').value); const speed = Number($('#csSpeed').value);
      const id = 'custom_' + Date.now().toString(36);
      state.customScenes.push({ id, name, color, bright, speed, fish: state.deviceState.fish || 6, lmode: 0, bubble: 1, wave: 1 });
      saveCustom(); closeModal(); renderScenes();
      applyScene(id);
    };
  }

  /* ================= 应用控制 ================= */
  function applyLight(patch) {
    const st = state.deviceState;
    const payload = { color: patch.color ?? st.lcol, bright: patch.bright ?? st.bright, mode: patch.mode ?? st.lmode };
    sendCommand('light', payload, { label: 'light' }).then(() => { Object.assign(st, { lcol: payload.color, bright: payload.bright, lmode: payload.mode }); syncUIFromState(); }).catch(() => { toast('灯光命令失败', true); syncUIFromState(); });
  }
  function applyAnimSpeed(v) { applySend('anim', { speed: v }, 'speed', () => { state.deviceState.speed = v; }); }
  function applyFish(v) { applySend('fish', { count: v }, 'fish', () => { state.deviceState.fish = v; }); }
  function applyFx() { const b = $('#bubbleSw').checked ? 1 : 0, wv = $('#waveSw').checked ? 1 : 0; applySend('fx', { bubble: b, wave: wv }, 'fx', () => { state.deviceState.bubble = b; state.deviceState.wave = wv; }); }
  function applySend(cmd, payload, label, onOk) { sendCommand(cmd, payload, { label }).then(() => { onOk && onOk(); syncUIFromState(); }).catch(() => { toast('命令发送失败', true); syncUIFromState(); }); }

  /* ================= 事件绑定 ================= */
  function bindEvents() {
    // 导航
    $$('.nav-item').forEach((n) => n.onclick = () => switchTab(n.dataset.tab));

    // 首页快捷
    $('#qLight').onclick = () => { switchTab('control'); setTimeout(() => $('#brightSlider').focus && $('#brightSlider').focus(), 200); };
    $('#qFeed').onclick = openFeedConfirm;
    $('#qScene').onclick = () => switchTab('scene');
    $('#qSensor').onclick = () => switchTab('sensor');
    $('#feedBtn').onclick = openFeedConfirm;

    // 预览：长按放大 / 点击放大按钮
    const pv = $('#previewFrame');
    let lpTimer = null;
    pv.addEventListener('pointerdown', () => { lpTimer = setTimeout(() => openPreviewZoom(), 600); });
    ['pointerup', 'pointerleave', 'pointercancel', 'pointermove'].forEach((ev) => pv.addEventListener(ev, (e) => { if (ev === 'pointermove' && lpTimer) return; clearTimeout(lpTimer); }));
    $('#zoomBtn').onclick = (e) => { e.stopPropagation(); openPreviewZoom(); };

    // 灯光
    $('#brightSlider').addEventListener('input', () => { const v = Number($('#brightSlider').value); $('#brightVal').textContent = v + '%'; paintSlider($('#brightSlider')); if (Date.now() - (bindEvents._lb || 0) > 180) { bindEvents._lb = Date.now(); applyLight({ bright: v }); } });
    $('#brightSlider').addEventListener('change', () => { const v = Number($('#brightSlider').value); applyLight({ bright: v }); });
    $('#speedSlider').addEventListener('input', () => { const v = Number($('#speedSlider').value); $('#speedVal').textContent = v.toFixed(1) + '×'; paintSlider($('#speedSlider')); });
    $('#speedSlider').addEventListener('change', () => { applyAnimSpeed(Number($('#speedSlider').value)); });
    $$('#lightModes .chip').forEach((c) => c.onclick = () => { applyLight({ mode: Number(c.dataset.v) }); });
    $('#fishMinus').onclick = () => { const v = clamp((state.deviceState.fish || 6) - 1, 1, 12); state.deviceState.fish = v; $('#fishVal').textContent = v + ' 条'; applyFish(v); };
    $('#fishPlus').onclick = () => { const v = clamp((state.deviceState.fish || 6) + 1, 1, 12); state.deviceState.fish = v; $('#fishVal').textContent = v + ' 条'; applyFish(v); };
    $('#bubbleSw').onchange = applyFx; $('#waveSw').onchange = applyFx;

    // 传感器
    $('#calibBtn').onclick = openCalib;
    $('#sensSlider').addEventListener('input', () => { const v = Number($('#sensSlider').value); $('#sensVal').textContent = v.toFixed(2) + ' g'; paintSlider($('#sensSlider')); });
    $('#sensSlider').addEventListener('change', () => { const v = Number($('#sensSlider').value); applySend('sens', { value: v }, 'sens', () => { state.deviceState.sens = v; }); });
    [['#gShake', 'shake', 'gs'], ['#gTilt', 'tilt', 'gt'], ['#gFace', 'face', 'gf']].forEach(([sel, key, stKey]) => {
      $(sel).onchange = () => { const v = $(sel).checked ? 1 : 0; sendCommand('gesture', { [key]: v }, { label: 'gesture' }).then(() => { state.deviceState[stKey] = v; }).catch(() => { $(sel).checked = !v; toast('手势设置失败', true); }); };
    });

    // 场景
    $('#addSceneBtn').onclick = openCustomSceneSheet;

    // 设置
    $('#bleCard').onclick = () => confirmDialog({ title: 'BLE 蓝牙', text: state.connected ? '当前已通过 BLE 连接 CyberAquarium。\n断开后可重新扫描连接。' : '当前未连接，点击确定开始扫描。', okText: state.connected ? '断开连接' : '扫描连接', danger: state.connected, onOk: async () => { if (state.connected) { ble.disconnect(); toast('已断开'); } else { closeModal(); startOnboarding(); } } });
    $('#wifiCard').onclick = openWifiSheet;
    $('#otaRow').onclick = openOtaSheet;
    $('#logRow').onclick = openLogSheet;
    $('#factoryRow').onclick = () => confirmDialog({ title: '恢复出厂设置', text: '将清除设备保存的传感器零偏、喂食冷却与亮度记录，并重启设备。\n此操作不可撤销，确定继续吗？', okText: '确认恢复', danger: true, onOk: async () => { await sendCommand('factory', {}, { label: 'factory', timeout: 1000 }); toast('已恢复出厂，设备重启中'); $('#otaText').textContent = '当前 v1.5.0 ›'; } });
  }

  function openFeedConfirm() {
    confirmDialog({ title: '投放鱼食', text: '将向鱼缸投放 5 粒鱼食。\n（喂食后设备进入 8 秒冷却）', okText: '投放', onOk: async () => { await sendCommand('feed', {}, { label: 'feed' }); preview.foods.push({ x: 40 + Math.random() * 48, y: 6, v: 14, born: performance.now() }); preview.foods.push({ x: 48 + Math.random() * 32, y: 4, v: 12, born: performance.now() }); preview.foods.push({ x: 52 + Math.random() * 24, y: 5, v: 16, born: performance.now() }); toast('鱼食已投放'); } });
  }

  function openPreviewZoom() {
    if (!state.connected) return;
    const root = $('#modalRoot');
    let scale = 2;
    root.innerHTML = `<div class="fullscreen-preview" id="fp"><canvas id="fpCanvas" width="128" height="128"></canvas><div class="fp-scale"><button class="btn btn-secondary btn-sm" data-s="2">2×</button><button class="btn btn-secondary btn-sm" data-s="3">3×</button><button class="btn btn-secondary btn-sm" data-s="4">4×</button></div><button class="fp-close" id="fpClose">关闭预览</button></div>`;
    const ctx = $('#fpCanvas').getContext('2d'); ctx.imageSmoothingEnabled = false;
    const apply = (s) => { scale = s; const cv = $('#fpCanvas'); cv.style.width = 128 * s * 1.0 + 'px'; cv.style.height = 128 * s * 1.0 + 'px'; cv.style.maxWidth = '92vw'; cv.style.maxHeight = '70vh'; cv.style.width = Math.min(128 * s, window.innerWidth * 0.92) + 'px'; cv.style.height = Math.min(128 * s, window.innerWidth * 0.92) + 'px'; };
    apply(2);
    root.querySelectorAll('.fp-scale button').forEach((b) => b.onclick = () => apply(Number(b.dataset.s)));
    $('#fpClose').onclick = () => { clearInterval(zoomTimer); closeModal(); };
    $('#fp').onclick = (e) => { if (e.target.id === 'fp') { clearInterval(zoomTimer); closeModal(); } };
    const zoomTimer = setInterval(() => { const src = $('#previewCanvas'); if (ctx && src) { ctx.imageSmoothingEnabled = false; ctx.drawImage(src, 0, 0); } }, 33);
  }

  function openCalib() {
    if (state.calib.running) { sendCommand('calib', { action: 'cancel' }, { label: 'calib' }).catch(() => {}); state.calib.running = false; updateCalibCard(0); closeModal(); return; }
    openSheet(`
      <h3>传感器校准</h3>
      <div class="sheet-body">
        <div class="calib-step active" id="cs1">① 将鱼缸平放于桌面，保持静止</div>
        <div class="calib-step" id="cs2">② 等待约 2.5 秒采集零偏</div>
        <div class="calib-step" id="cs3">③ 零偏写入并通过 BLE 保存</div>
        <div class="progress-track"><div class="progress-fill" id="calibFill"></div></div>
        <div style="display:flex;justify-content:space-between"><span class="calib-step" id="calibPhase">准备中…</span><span class="calib-pct" id="calibPct">0%</span></div>
        <div class="dialog-actions">
          <button class="btn btn-ghost" id="calibCancel">取消</button>
          <button class="btn btn-primary" id="calibStart">开始</button>
        </div>
      </div>`);
    $('#calibCancel').onclick = () => { if (state.calib.running) sendCommand('calib', { action: 'cancel' }, { label: 'calib' }).catch(() => {}); state.calib.running = false; updateCalibCard(0); closeModal(); };
    $('#calibStart').onclick = async () => {
      const b = $('#calibStart'); b.disabled = true; b.textContent = '校准中…';
      sendCommand('calib', { action: 'start' }, { label: 'calib', retry: 0, timeout: 6000 }).then(() => { state.calib.running = true; updateCalibCard(1); }).catch(() => { b.disabled = false; b.textContent = '开始'; toast('校准指令发送失败', true); });
      const steps = ['#cs1', '#cs2', '#cs3'];
      steps.forEach((s) => $(s).classList.remove('done', 'active'));
      $(steps[0]).classList.add('active');
    };
  }

  function openWifiSheet() {
    openSheet(`
      <h3>WiFi 配网</h3>
      <div class="sheet-body">
        <p style="margin-bottom:6px">将鱼缸接入 2.4GHz WiFi，便于天气与时钟同步。</p>
        <label class="field-label">WiFi 名称 (SSID)</label>
        <input class="input" id="wifiSsid" placeholder="例如 D202" autocomplete="off" />
        <label class="field-label">密码</label>
        <input class="input" id="wifiPass" type="password" placeholder="WiFi 密码" autocomplete="off" />
        <div class="dialog-actions">
          <button class="btn btn-ghost" id="wifiCancel">取消</button>
          <button class="btn btn-primary" id="wifiSend">发送配网</button>
        </div>
      </div>`);
    $('#wifiCancel').onclick = closeModal;
    $('#wifiSend').onclick = async () => {
      const ssid = $('#wifiSsid').value.trim(), pass = $('#wifiPass').value;
      if (!ssid) { toast('请输入 WiFi 名称', true); return; }
      const b = $('#wifiSend'); b.disabled = true; b.textContent = '发送中…';
      try { await sendCommand('wifi', { ssid, pass }, { label: 'wifi' }); toast('配网信息已发送'); closeModal(); }
      catch (e) { b.disabled = false; b.textContent = '发送配网'; toast('当前固件未开放运行时配网，需在固件中写入 WiFi 信息', true); }
    };
  }

  function openOtaSheet() {
    openSheet(`
      <h3>固件更新</h3>
      <div class="sheet-body">
        <div style="display:flex;justify-content:space-between"><span>当前版本</span><b style="font-family:var(--font-mono);color:var(--text-primary)">v1.5.0</b></div>
        <div class="progress-track"><div class="progress-fill" id="otaFill"></div></div>
        <div id="otaMsg" class="calib-step">点击检查更新，通过 BLE 查询设备固件版本。</div>
        <div class="dialog-actions">
          <button class="btn btn-ghost" id="otaClose">关闭</button>
          <button class="btn btn-primary" id="otaCheck">检查更新</button>
        </div>
      </div>`);
    $('#otaClose').onclick = closeModal;
    $('#otaCheck').onclick = async () => {
      const b = $('#otaCheck'); b.disabled = true; b.textContent = '检查中…';
      const fill = $('#otaFill'); fill.style.width = '40%';
      try {
        const res = await sendCommand('ota', { action: 'check' }, { label: 'ota' });
        fill.style.width = '100%'; fill.classList.add('done');
        const latest = res.latest || 'v1.5.0';
        $('#otaMsg').textContent = res.version === latest ? `已是最新版本 ${res.version}` : `发现新版本 ${latest}（当前 ${res.version}）`;
        $('#otaMsg').className = 'calib-step done';
        $('#otaText').textContent = `当前 ${res.version || 'v1.5.0'} ›`;
        b.textContent = '检查更新'; b.disabled = false;
      } catch (e) {
        fill.style.width = '0%'; $('#otaMsg').textContent = '检查失败：' + ((e && e.err) || '超时'); $('#otaMsg').className = 'calib-step';
        b.textContent = '重试'; b.disabled = false; toast('OTA 检查失败', true);
      }
    };
  }

  function openLogSheet() {
    const html = logs.length ? logs.map((l) => `<span class="${l.cls}">[${pad2(l.t.getHours())}:${pad2(l.t.getMinutes())}:${pad2(l.t.getSeconds())}]</span> ${l.msg}`).join('\n') : '暂无日志';
    openSheet(`
      <h3>运行日志</h3>
      <div class="log-view">${html}</div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" id="logClose">关闭</button>
        <button class="btn btn-primary" id="logExport">导出日志</button>
      </div>`);
    $('#logClose').onclick = closeModal;
    $('#logExport').onclick = () => {
      const txt = logs.map((l) => `[${l.t.toISOString()}] ${l.msg}`).join('\n');
      try {
        const blob = new Blob([txt], { type: 'text/plain' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `cyber-aquarium-log-${Date.now()}.txt`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        toast('日志已导出');
      } catch { toast('当前环境不支持导出', true); }
    };
  }

  /* ================= 引导页 ================= */
  function startOnboarding() {
    $('#app').classList.add('hidden');
    $('#onboarding').classList.remove('hidden');
    $('#onbStep1').classList.remove('hidden');
    $('#onbStep2').classList.add('hidden');
    $('#onbRetryBtn').classList.add('hidden');
    $('#onbHint').textContent = '点下方按钮开始寻找你的鱼缸';
    ['#stepIco1', '#stepIco2', '#stepIco3'].forEach((s) => { $(s).textContent = '○'; });
  }
  function setStep(n, ok) { const ico = $('#stepIco' + n); ico.textContent = ok ? '●' : '✕'; const row = ico.closest('.step-row'); row.classList.toggle('done', ok); row.classList.toggle('fail', !ok); }

  async function scanAndConnect() {
    const btn = $('#scanBtn'); btn.disabled = true; btn.textContent = '扫描中…';
    $('#onbStep1').classList.add('hidden'); $('#onbStep2').classList.remove('hidden');
    $('#onbStep2Hint').textContent = '正在查找 CyberAquarium…';
    try {
      if (!ble.supported()) throw new Error('当前浏览器不支持 Web Bluetooth，请使用安卓 Chrome 并确保页面为 HTTPS');
      await ble.connect();
      setStep(1, true); setStep(2, true); setStep(3, true);
      $('#onbStep2Hint').textContent = '连接成功，正在进入控制台…';
      setTimeout(onConnected, 500);
    } catch (e) {
      log('连接失败：' + (e && e.message), 'err');
      $('#onbStep2Hint').textContent = (e && e.message) ? e.message : '连接已取消或失败';
      $('#onbRetryBtn').classList.remove('hidden');
      setStep(1, false); setStep(2, false); setStep(3, false);
    } finally { btn.disabled = false; btn.textContent = '扫描并连接设备'; }
  }

  /* ================= 初始化 ================= */
  function init() {
    loadFav(); loadCustom();
    preview.init(); renderSwatches(); renderScenes(); bindEvents();
    $$('.slider').forEach(paintSlider);
    paintLevel();
    $('#scanBtn').onclick = scanAndConnect;
    $('#onbRetryBtn').onclick = () => { $('#onbStep2').classList.add('hidden'); $('#onbStep1').classList.remove('hidden'); $('#onbRetryBtn').classList.add('hidden'); };
    $('#obReconnect').onclick = () => {
      if (!state.device) { startOnboarding(); return; }
      const ob = $('#offlineBanner'); ob.classList.add('ok'); $('#obText').textContent = '正在重连…';
      log('尝试重连', 'ok');
      ble.attach(state.device).then(() => { onConnected(); toast('已重新连接'); }).catch(() => { ob.classList.remove('ok'); $('#obText').textContent = '重连失败 · 点击重试'; });
    };
    if (navigator.serviceWorker && location.protocol.startsWith('http')) { navigator.serviceWorker.register('sw.js').catch(() => {}); }

    let lastSensorUI = 0;
    function frame(now) {
      renderPreview(now);
      if (now - lastSensorUI > 1000 / SENSOR_HZ) { lastSensorUI = now; if (state.connected) renderSensorUI(); }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    document.addEventListener('visibilitychange', () => { if (document.hidden && state.connected) sendStream(false); else if (!document.hidden && state.connected) sendStream(true); });
    window.addEventListener('pageshow', () => { if (state.connected) { sendStream(true); } });
  }

  init();
})();
