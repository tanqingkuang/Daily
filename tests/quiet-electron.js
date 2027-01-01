// Only loaded by the test runner. Render the real pages without presenting OS windows.
const electron = require("electron");
const { app, BrowserWindow } = electron;
if (process.platform === "darwin") {
  app.setActivationPolicy("prohibited");
  app.dock.hide();
}

function QuietWindow(options) {
    const win = new BrowserWindow({
      ...options, show: false, skipTaskbar: true, focusable: false,
      webPreferences: { ...options.webPreferences, backgroundThrottling: false },
    });
    // Track requested visibility separately so tests can still check native visibility.
    win.requestedVisible = options.show !== false;
    win.on("show", () => { throw Error("静默测试意外显示了原生窗口"); });
    win.show = win.showInactive = () => { win.requestedVisible = true; };
    win.hide = () => { win.requestedVisible = false; };
    win.minimize = () => win.emit("minimize");
    win.focus = () => win.emit("focus");
    return win;
}

module.exports = { BrowserWindow: QuietWindow };
