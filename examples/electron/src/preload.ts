import { contextBridge, ipcRenderer } from "electron";
import { nextTicket, type TicketAPI } from "./api.js";

const tickets: TicketAPI = {
  async next() {
    const ticket: unknown = await ipcRenderer.invoke(nextTicket);
    if (typeof ticket !== "string") {
      throw new Error("Invalid ticket");
    }
    return ticket;
  },
};

contextBridge.exposeInMainWorld("tickets", tickets);
