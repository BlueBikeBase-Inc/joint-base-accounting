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
