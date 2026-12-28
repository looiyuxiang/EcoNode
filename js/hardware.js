/* PlastiCraft kiosk: connect the real ESP32 over the USB cable (Web Serial).
   Works in Chrome or Edge on a laptop. No internet and no database needed.

   ESP32 -> page (one JSON per line, see S5_Kiosk.ino):
     {"t":"live","g":0.4,"temp":219.6,"target":220,"power":21,"m":1.25,"slot":1,"fault":""}
     {"t":"bottle","g":18,"ok":true}
     {"t":"stuck"}   3 pushes and the bottle is still on the tray
   page -> ESP32: open | close | tare | push | heat 90 (demo) | real + heat 230 | heat 0 | reset | ping

   Extras for the demo and the test log:
   - live grams show on the "Drop it in" screen while the real kiosk is connected
   - the page says "ping" every 10 s; if it stops, the ESP32 turns the heater off
   - every bottle, heater change and safety stop goes into a test log you can download (CSV)

   The demo remote buttons keep working, so you can still present if a wire fails. */
(() => {
'use strict';
const API = window.PlastiCraft;
const demo = document.getElementById('demo');
if (!API || !demo) return;

const box = document.createElement('section');
box.className = 'grp';
box.id = 'hw';
box.innerHTML = `
  <h3>Real hardware <small id="hwState">Not connected</small></h3>
  <div class="grid">
    <button class="dbtn wide" id="hwConnect"><span>Connect the kiosk (USB)<small>Pick the ESP32 port, often "USB-SERIAL CH340"</small></span></button>
    <div class="dbtn wide" id="hwLive" hidden><span>Scale <b id="hwG">0</b> g · Nozzle <b id="hwT">–</b> °C<small id="hwMore">&nbsp;</small></span></div>
    <button class="dbtn" id="hwDemo" hidden><span>Demo heat 90 °C<small>safe show mode, no real filament</small></span></button>
    <button class="dbtn" id="hwHeat" hidden><span>Heat 230 °C<small>real filament only, on tile</small></span></button>
    <button class="dbtn" id="hwOff" hidden><span>Heater off<small>always safe</small></span></button>
    <button class="dbtn wide" id="hwTare" hidden><span>Zero the scale<small>only when the tray is empty</small></span></button>
    <button class="dbtn wide" id="hwLog"><span>Download test log (<b id="hwN">0</b> rows)<small>real readings only, CSV for Excel</small></span></button>
  </div>`;
demo.insertBefore(box, demo.querySelector('[data-grp=drop]'));

const $ = id => document.getElementById(id);
let port = null, writer = null, pinger = null, lastPing = 0, slotT = 0;
const slotWanted = () => (API.view() === 'insert' ? 1 : 0);
function ping() { lastPing = Date.now(); send('ping'); }

/* ---- test log: only numbers the real kiosk measured ---- */
const LOG = [['time', 'event', 'grams', 'accepted', 'nozzle_C', 'target_C', 'power_%', 'note']];
let lastLive = null, lastTarget = 0, lastFault = '', lastTempLog = 0;
function logRow(ev, g, ok, note) {
  const m = lastLive || {};
  LOG.push([new Date().toLocaleString('en-GB'), ev, g ?? '', ok ?? '', m.temp ?? '', m.target ?? '', m.power ?? '', note || '']);
  const n = $('hwN'); if (n) n.textContent = LOG.length - 1;
}
function downloadLog() {
  const csv = LOG.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `plasticraft_test_log_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---- live grams on the "Drop it in" screen ---- */
function showLiveGrams(g) {
  const art = document.querySelector('.insert-art');
  if (!art) return;
  let el = art.querySelector('.live-g');
  if (!el) {
    el = document.createElement('div');
    el.className = 'scale live-g';
    el.innerHTML = '<span></span> g <small>on the real scale now</small>';
    art.appendChild(el);
  }
  el.firstChild.textContent = Math.max(0, Math.round(g));
}

function setState(text, live) {
  $('hwState').textContent = text;
  box.classList.toggle('live', !!live);
}

async function send(cmd) {
  if (!writer) return;
  try { await writer.write(new TextEncoder().encode(cmd + '\n')); } catch (e) { /* port closed */ }
}

function onLine(line) {
  let m;
  try { m = JSON.parse(line); } catch (e) { return; }      // ignore boot text
  if (m.t === 'live') {
    lastLive = m;
    showLiveGrams(Number(m.g));
    // answer the ESP32 directly: browsers slow down timers when this tab is hidden
    if (Date.now() - lastPing > 5000) ping();
    // the ESP32 restarts when the port opens and can miss the first command: say it again
    if (m.slot !== slotWanted() && Date.now() - slotT > 1000) { slotT = Date.now(); send(slotWanted() ? 'open' : 'close'); }
    if (m.target !== lastTarget) { lastTarget = m.target; logRow('heater target', '', '', `${m.target} C`); }
    if (m.fault && m.fault !== lastFault) logRow('SAFETY STOP', '', '', m.fault);
    lastFault = m.fault;
    if (m.target > 0 && Date.now() - lastTempLog > 30000) { lastTempLog = Date.now(); logRow('heater reading'); }
    $('hwG').textContent = Number(m.g).toFixed(0);
    $('hwT').textContent = Number(m.temp).toFixed(0);
    $('hwMore').textContent = m.fault ? `Heater stopped: ${m.fault}. Fix it, then press Demo heat to clear.` :
      m.scale === 0 ? 'Scale not found: check the 4 HX711 wires' :
      m.cal === 0 ? 'Scale has no CAL number yet: do S2_Scale first' :
      m.target > 0 ? `Heating to ${m.target} °C · power ${m.power}% · ${Number(m.m).toFixed(2)} m pulled` : 'Heater off';
  } else if (m.t === 'stuck') {
    logRow('bottle stuck', '', '', 'still on the tray after 3 pushes');
    API.toast('Bottle is stuck on the tray. Lift the clear front and move it to the back.');
  } else if (m.t === 'bottle') {
    logRow('bottle', m.g, m.ok ? 'yes' : 'no', m.ok ? '' : 'over 50 g, handed back');
    if (!API.realBottle(m.g, m.ok)) API.toast('Bottle weighed, but the slot screen is not open.');
  }
}

async function readLoop() {
  const reader = port.readable.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    }
  } catch (e) { /* cable pulled */ }
  disconnected();
}

function disconnected() {
  writer = null; port = null;
  clearInterval(pinger); pinger = null;
  logRow('disconnected');
  setState('Not connected', false);
  ['hwLive', 'hwDemo', 'hwHeat', 'hwOff', 'hwTare'].forEach(id => { $(id).hidden = true; });
  $('hwConnect').hidden = false;
}

$('hwConnect').addEventListener('click', async () => {
  if (!('serial' in navigator)) { API.toast('Open this page in Chrome or Edge on a laptop to connect the kiosk.'); return; }
  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
    writer = port.writable.getWriter();
  } catch (e) { setState('Could not open the port', false); port = null; return; }
  setState('Connected', true);
  ['hwLive', 'hwDemo', 'hwHeat', 'hwOff', 'hwTare'].forEach(id => { $(id).hidden = false; });
  $('hwConnect').hidden = true;
  send(API.view() === 'insert' ? 'open' : 'close');
  ping(); pinger = setInterval(ping, 10000);
  logRow('connected');
  readLoop();
});

// after a safety stop the first press only clears it; the second press heats again
function clearedStop() {
  if (!lastFault) return false;
  send('reset'); logRow('safety stop cleared', '', '', lastFault);
  API.toast('Safety stop cleared. Check the wires, then press again to heat.');
  return true;
}
$('hwDemo').addEventListener('click', () => { if (!clearedStop()) send('heat 90'); });
$('hwHeat').addEventListener('click', async () => {
  if (clearedStop()) return;
  if (!confirm('230 °C is for real filament only.\n\nIs the hot rig OUT of the PVC box, on the tile, and are you watching it?')) return;
  await send('real'); send('heat 230');
});
$('hwLog').addEventListener('click', downloadLog);
$('hwOff').addEventListener('click', () => send('heat 0'));
$('hwTare').addEventListener('click', () => send('tare'));

// the real slot only weighs bottles while the kiosk screen says "drop it in"
API.onView = v => send(v === 'insert' ? 'open' : 'close');
addEventListener('beforeunload', () => { send('heat 0'); });
})();
