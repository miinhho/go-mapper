export const nextTicket = "tickets:next";

export interface TicketAPI {
  next(): Promise<string>;
}
