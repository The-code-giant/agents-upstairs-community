// Read-only environment hint. No file, shell, token or IPC methods.
const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld(
  "companyOS",
  Object.freeze({ platform: process.platform }),
);

contextBridge.exposeInMainWorld("officeDesktop", true);
