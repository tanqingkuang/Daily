const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dailyWorkStorage", {
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (state) => ipcRenderer.invoke("state:save", state),
  onReplacing: (callback) => {
    ipcRenderer.on("state:replacing", () => callback());
  },
  getDataFile: () => ipcRenderer.invoke("state:data-file"),
});
