/* Random Voice, Windows shell.
 *
 * A thin Chromium window around the shared client page. The microphone is
 * granted to the page by this shell, so the person using it never meets an
 * operating-system permission dialog they cannot see.
 */
const { app, BrowserWindow, Menu, session } = require("electron");
const path = require("path");

const SELF_TEST = process.argv.includes("--self-test");

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
if (SELF_TEST) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
}
function grantMedia() {
  const s = session.defaultSession;
  const allowed = ["media", "audioCapture", "microphone"];
  s.setPermissionRequestHandler((wc, permission, callback) => {
    callback(allowed.indexOf(permission) !== -1);
  });
  s.setPermissionCheckHandler((wc, permission) => allowed.indexOf(permission) !== -1);
}

function createWindow(show) {
  const win = new BrowserWindow({
    width: 560,
    height: 520,
    show: false,
    title: "Random Voice",
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, "app", "index.html"));
  win.once("ready-to-show", () => {
    if (show) { win.show(); win.focus(); }
  });
  return win;
}

async function runSelfTest(win) {
  try {
    await new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
    const raw = await win.webContents.executeJavaScript(`(async () => {
      const out = {};
      out.title = document.title;
      out.secureContext = window.isSecureContext;
      out.mqttLoaded = !!(window.mqtt && window.mqtt.connect);
      out.buttons = Array.from(document.querySelectorAll("button")).map(function (b) {
        return { name: b.textContent.trim(), disabled: b.disabled, type: b.type };
      });
      out.statusRole = document.getElementById("status").getAttribute("role");
      out.statusLive = document.getElementById("status").getAttribute("aria-live");
      out.status = document.getElementById("status").textContent;
      out.mediaDevices = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        out.microphone = "granted";
        out.tracks = s.getAudioTracks().length;
        s.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) {
        out.microphone = "failed: " + e.message;
      }
      return JSON.stringify(out);
    })()`, true);
    console.log("SELFTEST " + raw);
  } catch (e) {
    console.log("SELFTEST-ERROR " + (e && e.message ? e.message : String(e)));
  }
  app.exit(0);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  /* Electron only allows this once the app is ready; it forces the Chromium
     accessibility tree on so NVDA sees the page even if it starts late. */
  app.setAccessibilitySupportEnabled(true);
  grantMedia();
  const win = createWindow(!SELF_TEST);
  if (SELF_TEST) { runSelfTest(win); }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) { createWindow(true); }
  });
});

app.on("window-all-closed", () => {
  if (!SELF_TEST) { app.quit(); }
});
