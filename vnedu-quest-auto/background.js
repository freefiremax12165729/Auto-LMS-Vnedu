'use strict';

const MAX_LOGS = 300;
const BADGE_COLOR = '#0ea5e9';

const states = new Map();

function freshState() {
  return { running: false, logs: [], missions: {}, doneCount: 0, startedAt: 0, pass: 0, pending: null, total: null };
}

function getState(tabId) {
  let s = states.get(tabId);
  if (!s) {
    s = freshState();
    states.set(tabId, s);
  }
  return s;
}

function persist(tabId) {
  const s = getState(tabId);
  const key = `vq_tab_${tabId}`;
  chrome.storage.local
    .set({
      [key]: {
        running: s.running,
        logs: s.logs.slice(-MAX_LOGS),
        missions: s.missions,
        doneCount: s.doneCount,
        startedAt: s.startedAt,
        pass: s.pass,
        pending: s.pending,
        total: s.total,
        updatedAt: Date.now()
      }
    })
    .catch(() => {});
}

function setBadge(tabId, s) {
  let text = '';
  if (s.running) text = 'ON';
  else if (s.doneCount > 0) text = String(s.doneCount);
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR }).catch(() => {});
}

function pushLog(tabId, level, msg, ts) {
  const s = getState(tabId);
  s.logs.push({ level: level || 'info', msg: String(msg || ''), ts: ts || Date.now() });
  if (s.logs.length > MAX_LOGS) s.logs.splice(0, s.logs.length - MAX_LOGS);
}

function handleEvent(tabId, data) {
  if (!tabId || !data) return;
  const s = getState(tabId);
  const ev = data.event;
  const p = data.payload || {};

  if (ev === 'log') {
    pushLog(tabId, data.level, data.msg, data.ts);
    persist(tabId);
    return;
  }

  if (ev === 'ready') {
    if (s.running) {
      s.running = false;
      pushLog(tabId, 'warn', 'Trang bị tải lại — tiến trình đã dừng.');
    }
    setBadge(tabId, s);
    persist(tabId);
    return;
  }

  if (ev === 'state') {
    if (p.running) {
      s.running = true;
      s.logs = [];
      s.missions = {};
      s.doneCount = 0;
      s.startedAt = Date.now();
      s.pass = 0;
      s.pending = null;
      s.total = null;
    } else {
      s.running = false;
    }
    setBadge(tabId, s);
    persist(tabId);
    return;
  }

  if (ev === 'missions') {
    s.total = p.total;
    s.pending = p.pending;
    s.pass = p.pass;
    persist(tabId);
    return;
  }

  if (ev === 'mission_start') {
    s.missions[String(p.id)] = { title: p.title, module_id: p.module_id, status: 'running' };
    persist(tabId);
    return;
  }

  if (ev === 'mission_done') {
    s.missions[String(p.id)] = {
      title: p.title,
      module_id: p.module_id,
      status: p.ok ? 'done' : p.skipped ? 'skipped' : 'failed',
      error: p.error || ''
    };
    if (p.ok) s.doneCount += 1;
    setBadge(tabId, s);
    persist(tabId);
  }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'VQ_EVENT') return;
  const tabId = sender.tab && sender.tab.id;
  handleEvent(tabId, msg.data);
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  states.delete(tabId);
  chrome.storage.local.remove(`vq_tab_${tabId}`).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR }).catch(() => {});
});
