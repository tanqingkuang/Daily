const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dailyWorkStorage", {
  loadState: () => ipcRenderer.invoke("state:load"),
  migrate: () => ipcRenderer.invoke("state:migrate"),
  cancelMigration: () => ipcRenderer.invoke("state:cancel-migration"),
  saveState: (changes, label) => ipcRenderer.invoke("state:save", changes, label),
  move: direction => ipcRenderer.invoke("history:move", direction),
  onHistory: callback => ipcRenderer.on("history:request", (_, direction) => callback(direction)),
  onReplacing: (callback) => {
    ipcRenderer.on("state:replacing", () => callback());
  },
  getDataFile: () => ipcRenderer.invoke("state:data-file"),
});

contextBridge.exposeInMainWorld("dailyWorkWindow", {
  assistant: (command,args) => ipcRenderer.invoke("assistant",command,args),
  onAssistant: callback => ipcRenderer.on("assistant:open",callback),
  settings: defaults => ipcRenderer.invoke("settings:load",defaults),
  saveSetting: (key,value) => ipcRenderer.invoke("settings:save",key,value),
  getVersion: () => ipcRenderer.invoke("window:version"),
  mode: (mode, recordId) => ipcRenderer.invoke("window:mode", mode, recordId),
  expand: (open) => ipcRenderer.invoke("window:expand", open),
  move: (phase) => ipcRenderer.invoke("window:move", phase),
  menu: () => ipcRenderer.invoke("window:menu"),
  onCursorLeft: (callback) => ipcRenderer.on("window:cursor-left", () => callback()),
  onRefresh: (callback) => ipcRenderer.on("window:refresh", (_, recordId) => callback(recordId)),
});
