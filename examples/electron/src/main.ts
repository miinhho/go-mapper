import { app, BrowserWindow, ipcMain, net, protocol, session } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { nextTicket, type TicketAPI } from "./api.js";
import { NextTicket } from "./tickets.go";

const page = "app://tickets/index.html";
let window: BrowserWindow | null = null;

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);

function createWindow() {
  const current = new BrowserWindow({
    width: 440,
    height: 560,
    minWidth: 320,
    minHeight: 440,
    autoHideMenuBar: true,
    backgroundColor: "#123d40",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window = current;
  current.webContents.on("will-navigate", (event) => event.preventDefault());
  current.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  current.on("closed", () => {
    window = null;
  });
  current.loadURL(page).catch((error: unknown) => {
    if (!current.isDestroyed()) {
      console.error("Failed to load ticket dispenser", error);
      app.exit(1);
    }
  });
}

app.whenReady().then(() => {
  const files = new Map([
    [page, "index.html"],
    ["app://tickets/renderer.js", "renderer.js"],
    ["app://tickets/ticket.css", "ticket.css"],
  ]);
  protocol.handle("app", ({ url }) => {
    const file = files.get(url);
    if (!file) {
      return new Response(null, { status: 404 });
    }
    return net.fetch(pathToFileURL(join(import.meta.dirname, file)).href);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));

  ipcMain.handle(nextTicket, (event): ReturnType<TicketAPI["next"]> => {
    const frame = event.senderFrame;
    if (!window || frame !== window.webContents.mainFrame || frame.url !== page) {
      throw new Error("Unexpected ticket request");
    }
    return NextTicket();
  });

  createWindow();
  app.on("activate", () => {
    if (!window) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
