import { node } from "./ui.js";
let sdkReady;
export function initLIFF() {
  return (sdkReady ??= (async () => {
    const config = await (await fetch("/config.json")).json();
    if (!config.liffId) return false;
    if (!window.liff) {
      const sdk = node("script");
      sdk.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
      await new Promise((ok, no) => {
        sdk.onload = ok;
        sdk.onerror = no;
        document.head.append(sdk);
      });
    }
    await window.liff.init({ liffId: config.liffId });
    return true;
  })());
}

// Keep only the fact that a fresh LIFF launch is pending across the SDK redirect.
// The SDK restores the entry on the secondary URL after init.
export function beginGroupLaunch(params, storage) {
  if (params.has("liff.state")) {
    storage.setItem("group-launch-pending", "1");
    storage.removeItem("group-entry");
    storage.removeItem("selected-account");
  }
}
export function resolveGroupLaunch(params, storage) {
  const pending = !!storage.getItem("group-launch-pending");
  if (params.has("liff.state")) return "redirect_pending";
  if (params.has("entry")) {
    const entries = params.getAll("entry");
    if (entries.length === 1 && entries[0]) {
      storage.setItem("group-entry", entries[0]);
      storage.removeItem("group-launch-pending");
      return "ready";
    }
    storage.removeItem("group-entry");
    return "liff_entry_invalid";
  }
  if (pending) return "liff_entry_not_restored";
  return storage.getItem("group-entry") ? "ready" : "entry_missing";
}
