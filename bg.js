// Loads the Japanese word splitter into a frame only when that frame has Japanese subs,
// so it doesn't weigh down every page you visit.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'open-collection') {
    chrome.tabs.create({ url: chrome.runtime.getURL('collection.html') });
    return;
  }
  if (msg && msg.type === 'load-kuromoji' && sender.tab) {
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId] },
      files: ['lib/kuromoji.js'],
    }).then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});
