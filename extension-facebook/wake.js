// Runs only on the app's own page (127.0.0.1:7461): tells the page that the Facebook extension is installed, and
// wakes it when the page opens or is about to pull.
const wake = () => { try { chrome.runtime.sendMessage({ wake: true }).catch(() => {}); } catch (e) { /* reloaded */ } };
document.documentElement.dataset.luachFacebook = chrome.runtime.getManifest().version;
window.addEventListener("luach-wake", wake);
wake();
