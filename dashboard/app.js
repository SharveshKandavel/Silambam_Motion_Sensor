// ============================================================
//  SILAMBAM MOTION SENSOR — Dashboard App (app.js)
//  Supports: Web Bluetooth API + Demo/Simulation mode
//  Parses JSON from Arduino firmware over BLE serial
// ============================================================

'use strict';

// ── CONFIG ───────────────────────────────────────────────
const CONFIG = {
  REFERENCE_SPEED:     300,   // °/s — reference swing (calibrated)
  SLOW_THRESHOLD:      255,   // °/s — 15% below reference
  SWING_THRESHOLD:     300,   // °/s — swing detection minimum
  WAVEFORM_POINTS:     80,    // number of visible waveform samples
  BT_SERVICE_UUID:     '0000ffe0-0000-1000-8000-00805f9b34fb',
  BT_CHAR_UUID:        '0000ffe1-0000-1000-8000-00805f9b34fb',
};

// ── STATE ─────────────────────────────────────────────────
const state = {
  connected:    false,
  demoMode:     false,
  swingCount:   0,
  slowCount:    0,
  scoreAccum:   0,
  lastScore:    null,
  history:      [],          // [{num,tech,speed,score,slow}]
  gyroHistory:  { x:[], y:[], z:[] },
  accelHistory: { x:[], y:[], z:[] },
  isSwinging:   false,
  btDevice:     null,
  btChar:       null,
  demoInterval: null,
  demoPhase:    0,
  csvData:      [],
};

// ── DOM REFS ──────────────────────────────────────────────
const $ = id => document.getElementById(id);

const els = {
  splashScreen:   $('splash-screen'),
  dashScreen:     $('dashboard-screen'),
  btnBtConnect:   $('btn-bt-connect'),
  btnDemo:        $('btn-demo'),
  connectStatus:  $('connect-status'),
  connPill:       $('conn-pill'),
  connLabel:      $('conn-label'),
  btnDisconnect:  $('btn-disconnect'),
  speedValue:     $('speed-value'),
  techBadge:      $('tech-badge'),
  swingAlert:     $('swing-alert'),
  scoreValue:     $('score-value'),
  scoreArc:       $('score-arc'),
  statSwings:     $('stat-swings'),
  statAvg:        $('stat-avg'),
  statSlow:       $('stat-slow'),
  gyroCanvas:     $('gyro-canvas'),
  accelCanvas:    $('accel-canvas'),
  historyList:    $('history-list'),
  btnExport:      $('btn-export'),
  btnReset:       $('btn-reset'),
  btnCalibrate:   $('btn-calibrate'),
  slowToast:      $('slow-toast'),
  swingPanel:     $('swing-panel'),
  radarNeedle:    $('radar-needle'),
  radarCenter:    $('radar-center'),
};

// ── CANVAS SETUP ──────────────────────────────────────────
const gyroCtx  = els.gyroCanvas.getContext('2d');
const accelCtx = els.accelCanvas.getContext('2d');

function resizeCanvases() {
  const w = els.gyroCanvas.offsetWidth;
  els.gyroCanvas.width  = w || 360;
  els.accelCanvas.width = w || 360;
}
window.addEventListener('resize', resizeCanvases);
resizeCanvases();

// ── BLUETOOTH CONNECT ─────────────────────────────────────
els.btnBtConnect.addEventListener('click', async () => {
  if (!navigator.bluetooth) {
    showConnectError('Web Bluetooth not supported in this browser. Use Chrome on Android/Desktop.');
    return;
  }
  try {
    setConnectStatus('scanning', 'Scanning...');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ name: 'HC-06' }, { namePrefix: 'HC' }, { namePrefix: 'Silambam' }],
      optionalServices: [CONFIG.BT_SERVICE_UUID],
    });
    state.btDevice = device;
    device.addEventListener('gattserverdisconnected', onBtDisconnect);

    setConnectStatus('scanning', 'Connecting...');
    const server  = await device.gatt.connect();
    const service = await server.getPrimaryService(CONFIG.BT_SERVICE_UUID);
    state.btChar  = await service.getCharacteristic(CONFIG.BT_CHAR_UUID);

    await state.btChar.startNotifications();
    state.btChar.addEventListener('characteristicvaluechanged', onBtData);

    onConnected();
  } catch (err) {
    console.warn('BT Error:', err);
    setConnectStatus('idle', 'Disconnected');
    if (err.name !== 'NotFoundError')
      showConnectError('Connection failed: ' + err.message);
  }
});

// ── DEMO MODE ─────────────────────────────────────────────
els.btnDemo.addEventListener('click', () => {
  state.demoMode = true;
  onConnected();
  startDemoSimulation();
});

function startDemoSimulation() {
  let t = 0;
  let swingCooldown = 0;
  let inSwing = false;
  let peakMag = 0;
  let swingDuration = 0;

  state.demoInterval = setInterval(() => {
    t += 0.05;

    // Generate realistic Silambam motion
    const baseNoise = () => (Math.random() - 0.5) * 30;

    let gx = Math.sin(t * 1.3) * 80 + baseNoise();
    let gy = Math.cos(t * 0.9) * 60 + baseNoise();
    let gz = Math.sin(t * 2.1) * 40 + baseNoise();

    // Simulate swing events every ~3-5 seconds
    swingCooldown--;
    if (swingCooldown <= 0 && !inSwing) {
      if (Math.random() < 0.03) {
        inSwing = true;
        swingDuration = Math.floor(Math.random() * 12) + 8;
        peakMag = 0;
        swingCooldown = 60 + Math.floor(Math.random() * 40);
      }
    }

    if (inSwing) {
      const swingStrength = Math.random() < 0.15
        ? 200 + Math.random() * 60   // slow swing (15% chance)
        : 280 + Math.random() * 200; // normal/fast swing

      gx += Math.sin(swingDuration * 0.6) * swingStrength;
      gy += Math.cos(swingDuration * 0.8) * swingStrength * 0.7;
      gz += Math.sin(swingDuration * 1.2) * swingStrength * 0.5;

      const mag = Math.sqrt(gx*gx + gy*gy + gz*gz);
      if (mag > peakMag) peakMag = mag;
      swingDuration--;

      if (swingDuration <= 0) {
        inSwing = false;
        const score = Math.min(100, (peakMag / CONFIG.REFERENCE_SPEED) * 100);
        const isSlow = peakMag < CONFIG.SLOW_THRESHOLD;
        const tech = detectTech(gx, gy, gz, peakMag);

        const packet = {
          t: 'S',
          pk: peakMag.toFixed(1),
          sc: score.toFixed(1),
          sl: isSlow ? 1 : 0,
          tech: tech,
          cnt: ++state.swingCount,
          avg: ((state.scoreAccum + score) / state.swingCount).toFixed(1),
          slcnt: state.slowCount + (isSlow ? 1 : 0),
        };
        processSwingEvent(packet);
      }
    }

    const mag = Math.sqrt(gx*gx + gy*gy + gz*gz);
    const ax = Math.sin(t*0.7)*0.3 + (Math.random()-0.5)*0.2;
    const ay = Math.cos(t*0.5)*0.2 + (Math.random()-0.5)*0.1 + 1.0;
    const az = Math.sin(t*1.1)*0.15 + (Math.random()-0.5)*0.1;

    const livePacket = { t:'L', gx, gy, gz, ax, ay, az, sw: inSwing ? 1 : 0 };
    processLivePacket(livePacket);
  }, 50); // 20 Hz demo
}

function detectTech(gx, gy, gz, mag) {
  if (Math.abs(gz) > 0.6 * mag && mag > 200) return 'SPIN';
  if (mag < 250) return 'BLOCK';
  return 'STRIKE';
}

// ── BT DATA HANDLER ───────────────────────────────────────
let btBuffer = '';
function onBtData(event) {
  const bytes = new Uint8Array(event.target.value.buffer);
  btBuffer += new TextDecoder().decode(bytes);

  // Split on newline — Arduino sends \r\n
  const lines = btBuffer.split('\n');
  btBuffer = lines.pop(); // keep partial line

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const pkt = JSON.parse(trimmed);
      if (pkt.t === 'L') processLivePacket(pkt);
      else if (pkt.t === 'S') processSwingEvent(pkt);
    } catch(e) {
      // Partial packet — skip
    }
  }
}

// ── LIVE PACKET HANDLER ───────────────────────────────────
function processLivePacket(pkt) {
  const gx = parseFloat(pkt.gx);
  const gy = parseFloat(pkt.gy);
  const gz = parseFloat(pkt.gz);
  const ax = parseFloat(pkt.ax);
  const ay = parseFloat(pkt.ay);
  const az = parseFloat(pkt.az);
  const isSwinging = pkt.sw === 1;

  const gyroMag = Math.sqrt(gx*gx + gy*gy + gz*gz);

  // Update speed display
  els.speedValue.textContent = Math.round(gyroMag);

  // Radar needle angle based on gyro X/Y direction
  const angle = Math.atan2(gy, gx) * (180 / Math.PI);
  els.radarNeedle.setAttribute('transform', `rotate(${angle}, 100, 100)`);

  // Radar center glow during swing
  if (isSwinging) {
    els.radarCenter.style.filter = 'drop-shadow(0 0 8px var(--neon-green))';
    els.radarCenter.setAttribute('r', '10');
    els.swingPanel.classList.add('active-swing');
  } else {
    els.radarCenter.style.filter = 'drop-shadow(0 0 4px var(--neon-green))';
    els.radarCenter.setAttribute('r', '8');
    els.swingPanel.classList.remove('active-swing');
  }

  // Push waveform data
  pushWave(state.gyroHistory, gx, gy, gz);
  pushWave(state.accelHistory, ax * 100, ay * 100, az * 100); // scale accel for canvas

  // CSV logging
  state.csvData.push({
    ts: Date.now(),
    gx: gx.toFixed(1), gy: gy.toFixed(1), gz: gz.toFixed(1),
    ax: ax.toFixed(3), ay: ay.toFixed(3), az: az.toFixed(3),
    swing: isSwinging ? 1 : 0,
  });

  // Draw waveforms
  drawWaveform(gyroCtx,  els.gyroCanvas,  state.gyroHistory,  2000);
  drawWaveform(accelCtx, els.accelCanvas, state.accelHistory, 200);
}

function pushWave(history, x, y, z) {
  history.x.push(x);
  history.y.push(y);
  history.z.push(z);
  if (history.x.length > CONFIG.WAVEFORM_POINTS) {
    history.x.shift(); history.y.shift(); history.z.shift();
  }
}

// ── SWING EVENT HANDLER ───────────────────────────────────
function processSwingEvent(pkt) {
  const score  = parseFloat(pkt.sc);
  const peak   = parseFloat(pkt.pk);
  const isSlow = pkt.sl === 1;
  const tech   = (pkt.tech || 'STRIKE').toString().toUpperCase();
  const count  = parseInt(pkt.cnt);
  const avg    = parseFloat(pkt.avg);
  const slcnt  = parseInt(pkt.slcnt);

  state.lastScore  = score;
  state.swingCount = count;
  state.slowCount  = slcnt;
  state.scoreAccum += score;

  // Update score ring
  updateScoreRing(score);

  // Update stats
  els.statSwings.textContent = count;
  els.statAvg.textContent    = avg.toFixed(0);
  els.statSlow.textContent   = slcnt;

  // Update tech badge
  els.techBadge.textContent = tech;
  els.techBadge.className = 'tech-badge ' + tech.toLowerCase();

  // Slow swing alert
  if (isSlow) {
    els.swingAlert.textContent = '⚠ SLOW SWING';
    showSlowToast();
  } else {
    els.swingAlert.textContent = '';
  }

  // Add to history
  addHistoryItem({ num: count, tech, speed: Math.round(peak), score: Math.round(score), slow: isSlow });
}

// ── SCORE RING ────────────────────────────────────────────
function updateScoreRing(score) {
  const circumference = 2 * Math.PI * 50; // r=50
  const offset = circumference - (score / 100) * circumference;
  els.scoreArc.style.strokeDashoffset = offset;

  els.scoreValue.textContent = Math.round(score);

  // Color based on score
  if (score >= 75) {
    els.scoreArc.style.stroke = 'var(--neon-green)';
    els.scoreValue.style.color = 'var(--neon-green)';
  } else if (score >= 50) {
    els.scoreArc.style.stroke = 'var(--neon-cyan)';
    els.scoreValue.style.color = 'var(--neon-cyan)';
  } else {
    els.scoreArc.style.stroke = 'var(--neon-red)';
    els.scoreValue.style.color = 'var(--neon-red)';
  }
}

// ── WAVEFORM CANVAS DRAWING ───────────────────────────────
function drawWaveform(ctx, canvas, history, maxVal) {
  const w = canvas.width;
  const h = canvas.height;
  const mid = h / 2;
  const xStep = w / CONFIG.WAVEFORM_POINTS;

  ctx.clearRect(0, 0, w, h);

  // Background grid
  ctx.strokeStyle = 'rgba(0,229,255,0.05)';
  ctx.lineWidth = 0.5;
  for (let y = 0; y <= h; y += h/4) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }

  // Center line
  ctx.strokeStyle = 'rgba(0,229,255,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();

  const axes = [
    { data: history.x, color: '#00ff88' },
    { data: history.y, color: '#00e5ff' },
    { data: history.z, color: '#bd00ff' },
  ];

  for (const axis of axes) {
    if (axis.data.length < 2) continue;
    ctx.beginPath();
    ctx.strokeStyle = axis.color;
    ctx.lineWidth = 1.5;
    ctx.shadowColor = axis.color;
    ctx.shadowBlur = 4;

    for (let i = 0; i < axis.data.length; i++) {
      const x = i * xStep;
      const y = mid - (axis.data[i] / maxVal) * (mid * 0.85);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
  }
}

// ── HISTORY LIST ──────────────────────────────────────────
function addHistoryItem(item) {
  state.history.unshift(item); // newest first

  // Remove empty state
  const empty = els.historyList.querySelector('.history-empty');
  if (empty) empty.remove();

  const el = document.createElement('div');
  el.className = `history-item ${item.slow ? 'slow' : item.tech.toLowerCase()}`;
  el.innerHTML = `
    <span class="hist-num">#${item.num}</span>
    <span class="hist-tech" style="color:${techColor(item.tech)}">${item.tech}</span>
    <span class="hist-speed">${item.speed} °/s</span>
    <span class="hist-score ${item.slow ? 'slow' : ''}">${item.score}</span>
    ${item.slow ? '<span class="hist-slow-tag">SLOW</span>' : ''}
  `;
  els.historyList.prepend(el);

  // Keep max 20 items
  while (els.historyList.children.length > 20) {
    els.historyList.lastChild.remove();
  }
}

function techColor(tech) {
  if (tech === 'SPIN') return 'var(--neon-purple)';
  if (tech === 'BLOCK') return 'var(--neon-yellow)';
  return 'var(--neon-green)';
}

// ── TOAST ─────────────────────────────────────────────────
let toastTimeout = null;
function showSlowToast() {
  els.slowToast.classList.add('show');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => els.slowToast.classList.remove('show'), 3000);
}

// ── CONNECT STATUS ────────────────────────────────────────
function setConnectStatus(state, text) {
  const dot = els.connectStatus.querySelector('.status-dot');
  const span = els.connectStatus.querySelector('span');
  dot.className = 'status-dot ' + (state === 'scanning' ? 'connected' : state);
  span.textContent = text;
}

function showConnectError(msg) {
  const info = document.querySelector('.connect-info p');
  if (info) { info.textContent = msg; info.style.color = 'var(--neon-red)'; }
}

// ── CONNECT / DISCONNECT ──────────────────────────────────
function onConnected() {
  state.connected = true;
  els.splashScreen.classList.remove('active');
  els.dashScreen.classList.add('active');
  els.connLabel.textContent = state.demoMode ? 'DEMO' : 'LIVE';
}

function onBtDisconnect() {
  state.connected = false;
  state.btDevice  = null;
  state.btChar    = null;
  els.connLabel.textContent = 'LOST';
  const dot = els.connPill.querySelector('.status-dot');
  dot.className = 'status-dot error';
}

els.btnDisconnect.addEventListener('click', () => {
  if (state.btDevice?.gatt?.connected) {
    state.btDevice.gatt.disconnect();
  }
  if (state.demoInterval) {
    clearInterval(state.demoInterval);
    state.demoInterval = null;
    state.demoMode = false;
  }
  state.connected = false;
  els.dashScreen.classList.remove('active');
  els.splashScreen.classList.add('active');
  setConnectStatus('idle', 'Disconnected');
});

// ── RESET SESSION ─────────────────────────────────────────
els.btnReset.addEventListener('click', () => {
  state.swingCount  = 0;
  state.slowCount   = 0;
  state.scoreAccum  = 0;
  state.lastScore   = null;
  state.history     = [];
  state.gyroHistory  = { x:[], y:[], z:[] };
  state.accelHistory = { x:[], y:[], z:[] };
  state.csvData     = [];

  els.statSwings.textContent   = '0';
  els.statAvg.textContent      = '--';
  els.statSlow.textContent     = '0';
  els.scoreValue.textContent   = '--';
  els.speedValue.textContent   = '0';
  els.techBadge.textContent    = 'IDLE';
  els.techBadge.className      = 'tech-badge';
  els.swingAlert.textContent   = '';
  els.historyList.innerHTML    = '<div class="history-empty">No swings recorded yet</div>';
  els.scoreArc.style.strokeDashoffset = '314';
  els.scoreArc.style.stroke    = 'var(--neon-green)';

  gyroCtx.clearRect(0, 0, els.gyroCanvas.width, els.gyroCanvas.height);
  accelCtx.clearRect(0, 0, els.accelCanvas.width, els.accelCanvas.height);
});

// ── CALIBRATE ────────────────────────────────────────────
els.btnCalibrate.addEventListener('click', () => {
  if (state.lastScore !== null && state.history.length > 0) {
    const lastPeak = state.history[0].speed;
    CONFIG.REFERENCE_SPEED = lastPeak;
    CONFIG.SLOW_THRESHOLD  = lastPeak * 0.85;
    const alert = document.createElement('div');
    alert.style.cssText = `
      position:fixed; top:80px; left:50%; transform:translateX(-50%);
      background:rgba(0,255,136,0.1); border:1px solid rgba(0,255,136,0.4);
      color:var(--neon-green); padding:10px 20px; border-radius:40px;
      font-family:var(--font-mono); font-size:12px; letter-spacing:1px;
      z-index:999; animation:fadeOut 2.5s ease forwards;
    `;
    alert.textContent = `✓ CALIBRATED: ${lastPeak} °/s`;
    document.body.appendChild(alert);
    setTimeout(() => alert.remove(), 2500);
  } else {
    const alert = document.createElement('div');
    alert.style.cssText = `
      position:fixed; top:80px; left:50%; transform:translateX(-50%);
      background:rgba(255,45,85,0.1); border:1px solid rgba(255,45,85,0.4);
      color:var(--neon-red); padding:10px 20px; border-radius:40px;
      font-family:var(--font-mono); font-size:12px; letter-spacing:1px;
      z-index:999;
    `;
    alert.textContent = '⚠ Perform a swing first to calibrate';
    document.body.appendChild(alert);
    setTimeout(() => alert.remove(), 2000);
  }
});

// ── CSV EXPORT ────────────────────────────────────────────
els.btnExport.addEventListener('click', () => {
  if (!state.csvData.length) return;
  const header = 'timestamp,gx,gy,gz,ax,ay,az,swing\n';
  const rows = state.csvData.map(r =>
    `${r.ts},${r.gx},${r.gy},${r.gz},${r.ax},${r.ay},${r.az},${r.swing}`
  ).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `silambam_session_${new Date().toISOString().slice(0,19).replace(/:/g,'-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

// ── FADE OUT KEYFRAME (inline) ────────────────────────────
const style = document.createElement('style');
style.textContent = `@keyframes fadeOut { 0%{opacity:1} 70%{opacity:1} 100%{opacity:0} }`;
document.head.appendChild(style);
