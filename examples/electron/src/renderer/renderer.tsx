import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

function TicketDispenser() {
  const [ticket, setTicket] = useState<string>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function takeTicket() {
    setPending(true);
    setFailed(false);
    try {
      setTicket(await window.tickets.next());
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <main>
      <h1>Ticket dispenser</h1>
      <section>
        <p id="label">Your number</p>
        <output aria-labelledby="label">{ticket ?? "----"}</output>
        {failed && <p role="alert">Couldn’t issue a ticket. Try again.</p>}
      </section>
      <button type="button" disabled={pending} onClick={takeTicket}>
        {pending ? "Printing…" : "Take a ticket"}
      </button>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing ticket dispenser root");
}
createRoot(root).render(
  <StrictMode>
    <TicketDispenser />
  </StrictMode>,
);
