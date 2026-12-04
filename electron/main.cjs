const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, net, protocol } = require("electron");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      allowServiceWorkers: true,
    },
  },
]);

function getStaticRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "out")
    : path.resolve(__dirname, "..", "out");
}

function installAppProtocol() {
  const staticRoot = getStaticRoot();

  protocol.handle("app", async (request) => {
    const requestUrl = new URL(request.url);
    if (requestUrl.hostname !== "bundle") {
      return new Response("Not found", { status: 404 });
    }

    let requestPath;
    try {
      requestPath = decodeURIComponent(requestUrl.pathname);
    } catch (error) {
      console.error("Invalid desktop asset path", error);
      return new Response("Bad request", { status: 400 });
    }

    const relativePath = requestPath.replace(/^[/\\]+/, "") || "index.html";
    const assetPath = path.resolve(staticRoot, relativePath);
    const relativeAssetPath = path.relative(staticRoot, assetPath);
    if (relativeAssetPath.startsWith("..") || path.isAbsolute(relativeAssetPath)) {
      return new Response("Not found", { status: 404 });
    }

    try {
      return await net.fetch(pathToFileURL(assetPath).href);
    } catch (error) {
      console.error(`Unable to load desktop asset: ${relativeAssetPath}`, error);
      return new Response("Not found", { status: 404 });
    }
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    title: "Procurement Monitoring",
    autoHideMenuBar: true,
    backgroundColor: "#f7f8f5",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://bundle/")) event.preventDefault();
  });
  window.loadURL("app://bundle/");
}

app.whenReady().then(() => {
  installAppProtocol();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
