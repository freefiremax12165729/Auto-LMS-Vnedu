'use strict';

const $ = (id) => document.getElementById(id);
let tab = null;
let current = null;
let busy = false;
const DEFAULT_CONFIG = { videoSpeed: 1, maxPasses: 3, mode: 'complete', resetPercent: 0.1, filter: '', autoReload: true };

function currentMode() {
  const el = document.querySelector('input[name="mode"]:checked');
  const v = el && el.value;
  return v === 'reset' || v === 'huge' || v === 'restore' ? v : 'complete';
}

function syncModeUi() {
  const mode = currentMode();
  const reset = mode === 'reset';
  $('completeBox').classList.toggle('hidden', reset);
  $('resetBox').classList.toggle('hidden', !reset);
  $('startBtn').textContent =
    mode === 'reset' ? 'Hạ tiến độ' : mode === 'huge' ? 'Đẩy 10^15%' : mode === 'restore' ? 'Khôi phục 100%' : 'Bắt đầu';
}

function isLmsUrl(url) {
  return /^https?:\/\/([^/]+\.)?lms\.vnedu\.vn(\/|$)/i.test(url || '');
}

async function findLmsTab() {
  const tabs = await chrome.tabs.query({});
  const lmsTabs = tabs.filter((t) => isLmsUrl(t.url));
  if (!lmsTabs.length) return null;
  const activeLms = lmsTabs.find((t) => t.active);
  if (activeLms) return activeLms;
  lmsTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return lmsTabs[0];
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtTime(ts) {
  const d = new Date(ts || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function renderLogs(logs) {
  const box = $('logs');
  if (!logs || !logs.length) {
    box.innerHTML = '<div class="empty">Chưa có hoạt động.</div>';
    return;
  }
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  box.innerHTML = logs
    .map(
      (l) =>
        `<div class="log log-${escapeHtml(l.level)}"><span class="t">${fmtTime(l.ts)}</span><span class="m">${escapeHtml(l.msg)}</span></div>`
    )
    .join('');
  if (atBottom || box.dataset.rendered !== '1') {
    box.scrollTop = box.scrollHeight;
    box.dataset.rendered = '1';
  }
}

function render(state) {
  current = state || null;
  const running = !!(state && state.running);
  $('dot').classList.toggle('on', running);
  $('statusPill').classList.toggle('on', running);
  $('statusPill').textContent = running ? 'đang chạy' : 'nhàn rỗi';
  $('startBtn').disabled = busy || !tab || running;
  $('stopBtn').disabled = busy || !tab || !running;
  $('statPass').textContent = `Lượt: ${state && state.pass ? state.pass : '—'}`;
  $('statPending').textContent = `Chưa xong: ${state && state.pending !== null && state.pending !== undefined ? state.pending : '—'}`;
  $('statDone').textContent = `Đã xong: ${state && state.doneCount ? state.doneCount : 0}`;
  renderLogs(state && state.logs);
}

function setNote(msg) {
  $('note').textContent = msg || '';
}

async function loadState() {
  if (!tab) return null;
  const key = `vq_tab_${tab.id}`;
  const got = await chrome.storage.local.get(key);
  return got[key] || null;
}

async function sendCmd(cmd, opts) {
  const msg = { type: 'VQ_CMD', cmd, opts };
  try {
    await chrome.tabs.sendMessage(tab.id, msg);
    return true;
  } catch (e) {
    // Tab was open before the extension loaded — inject the scripts once, then retry.
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['content/main.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/bridge.js'] });
    await new Promise((r) => setTimeout(r, 250));
    await chrome.tabs.sendMessage(tab.id, msg);
    return true;
  }
}

async function onStart() {
  if (!tab || busy) return;
  busy = true;
  setNote('Đang gửi lệnh bắt đầu...');
  render(current);
  try {
    const cfg = {
      videoSpeed: Number($('speed').value) || 1,
      maxPasses: Number($('passes').value) || 3,
      mode: currentMode(),
      resetPercent: Number($('resetPct').value) || 0.1,
      filter: $('filter').value.trim(),
      autoReload: $('autoReload').checked
    };
    await chrome.storage.local.set({ vq_config: cfg });
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await sendCmd('start', cfg);
    setNote(
      cfg.mode === 'reset'
        ? `Đã gửi lệnh hạ tiến độ về ${cfg.resetPercent}%${cfg.filter ? ` (lọc "${cfg.filter}")` : ''}.`
        : cfg.mode === 'huge'
          ? 'Đã gửi lệnh đẩy tiến độ lên 10^15%. Giữ tab LMS ở foreground.'
          : cfg.mode === 'restore'
            ? 'Đã gửi lệnh khôi phục các module >100% về 100.00%.'
            : 'Đã gửi lệnh. Giữ tab LMS ở foreground để timer không bị throttle.'
    );
  } catch (e) {
    setNote('Không gửi được lệnh: ' + (e && e.message ? e.message : String(e)));
  } finally {
    busy = false;
    render(current);
  }
}

async function onStop() {
  if (!tab || busy) return;
  busy = true;
  setNote('Đang dừng...');
  render(current);
  try {
    await sendCmd('stop');
    setNote('');
  } catch (e) {
    setNote('Không gửi được lệnh dừng: ' + (e && e.message ? e.message : String(e)));
  } finally {
    busy = false;
    render(current);
  }
}

function downloadLog() {
  const logs = (current && current.logs) || [];
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const lines = [
    'vnEdu Quest Auto - log',
    `Time: ${now.toISOString()}`,
    `Tab: ${tab ? tab.url : ''}`,
    `Running: ${current && current.running ? 'yes' : 'no'}`,
    `Pass: ${current && current.pass ? current.pass : '-'}`,
    `Pending: ${current && current.pending != null ? current.pending : '-'}`,
    `Done: ${current && current.doneCount ? current.doneCount : 0}`,
    ''
  ].concat(
    logs.map((l) => `[${fmtTime(l.ts)}] ${String(l.level || 'info').toUpperCase()} ${l.msg}`)
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `vnedu-quest-log-${stamp}.txt`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(a.href);
    } catch (e) {
      /* ignore */
    }
    if (a.parentNode) a.parentNode.removeChild(a);
  }, 1200);
  setNote(`Đã tải log (${logs.length} dòng).`);
}

async function init() {
  const saved = await chrome.storage.local.get('vq_config');
  const cfg = { ...DEFAULT_CONFIG, ...(saved.vq_config || {}) };
  $('speed').value = String([1, 2, 5, 10].includes(Number(cfg.videoSpeed)) ? Number(cfg.videoSpeed) : 1);
  $('passes').value = String([1, 2, 3, 5].includes(Number(cfg.maxPasses)) ? Number(cfg.maxPasses) : 3);
  const mode = ['reset', 'huge', 'restore'].includes(cfg.mode) ? cfg.mode : 'complete';
  const radio = document.querySelector(`input[name="mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  $('resetPct').value = String([0.1, 1].includes(Number(cfg.resetPercent)) ? Number(cfg.resetPercent) : 0.1);
  $('filter').value = cfg.filter || '';
  $('autoReload').checked = cfg.autoReload !== false;
  syncModeUi();

  tab = await findLmsTab();
  if (!tab) {
    $('tabInfo').textContent = 'Không có tab LMS nào đang mở';
    setNote('Mở trang LMS (vd: https://<truong>.lms.vnedu.vn/app/) rồi bấm lại biểu tượng tiện ích.');
    render(null);
    return;
  }
  let host = tab.url || '';
  try {
    host = new URL(tab.url).host;
  } catch (e) {
    /* keep raw */
  }
  $('tabInfo').textContent = host;
  setNote('');
  render(await loadState());
}

$('startBtn').addEventListener('click', onStart);
$('stopBtn').addEventListener('click', onStop);
$('downloadLogBtn').addEventListener('click', downloadLog);
document.querySelectorAll('input[name="mode"]').forEach((el) => el.addEventListener('change', syncModeUi));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !tab) return;
  const key = `vq_tab_${tab.id}`;
  if (changes[key]) {
    render(changes[key].newValue || null);
  }
});

init();
