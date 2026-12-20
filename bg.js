// Background script: loads the word splitter on demand, opens the patterns page, and
// talks to Jimaku (jimaku.cc) for Japanese subtitles when a site has none.
importScripts('jimaku.js');

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'open-collection') {
    chrome.tabs.create({ url: chrome.runtime.getURL('collection.html') });
    return;
  }
  // Loads the Japanese word splitter into a frame only when that frame has Japanese subs,
  // so it doesn't weigh down every page you visit.
  if (msg && msg.type === 'load-kuromoji' && sender.tab) {
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId] },
      files: ['lib/kuromoji.js'],
    }).then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg && typeof msg.type === 'string' && msg.type.startsWith('jimaku-')) {
    JIMAKU.handle(msg).then(sendResponse).catch(err => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true;
  }
});
