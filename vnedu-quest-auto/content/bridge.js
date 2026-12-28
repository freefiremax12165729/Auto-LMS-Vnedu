(() => {
  'use strict';
  if (window.__vqBridgeInstalled) return;
  window.__vqBridgeInstalled = true;

  const CH = '__vnedu_quest__';

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.ch !== CH || d.dir !== 'event') return;
    try {
      chrome.runtime.sendMessage({ type: 'VQ_EVENT', data: d }).catch(() => {});
    } catch (e) {
      /* extension context invalidated */
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'VQ_CMD') return;
    window.postMessage({ ch: CH, dir: 'cmd', cmd: msg.cmd, opts: msg.opts, id: msg.id }, '*');
    sendResponse({ forwarded: true });
    return true;
  });
})();
