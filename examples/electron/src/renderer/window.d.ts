import type { TicketAPI } from "../api.js";

declare global {
  interface Window {
    readonly tickets: TicketAPI;
  }
}
