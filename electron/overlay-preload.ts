import { contextBridge, ipcRenderer } from "electron";

// Minimal bridge for the snip overlay window. The overlay shows a frozen
// screenshot, lets the user drag a selection box, and reports the selection back
// as ratios (0..1) so the main process can crop the capture without any DPI math.
contextBridge.exposeInMainWorld("snip", {
  onImage: (callback: (dataUrl: string) => void) => {
    ipcRenderer.on("snip:image", (_event, dataUrl: string) => callback(dataUrl));
  },
  submit: (rect: { xRatio: number; yRatio: number; wRatio: number; hRatio: number }) =>
    ipcRenderer.send("snip:submit", rect),
  cancel: () => ipcRenderer.send("snip:cancel")
});
