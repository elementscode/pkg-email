/**
 * These tests commit for real, because two notifications that arrive at the
 * same moment are separate requests on separate database connections.
 * Inside a test's own transaction there is one connection and nothing runs
 * in parallel. Every row they commit is for an address at
 * racetest.example, and each test removes what it wrote.
 *
 * @test tx=false
 */
import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { SesEvent, handleEvent } from "./events";

const OPTIONS = { signingSecret: "secret-one" };

const RACERS = 8;

/* The addresses every notification names, some first to last and some last
   to first. */
const ADDRESSES = Array.from({ length: 40 }, (unused, at) => `person${String(at).padStart(2, "0")}@racetest.example`);

function cleanUp(): void {
  db.query`
    delete from email.suppressions
    where address like '%@racetest.example'
  `;

  configure(OPTIONS);
}

function suppressed(): string[] {
  return db.query<{ address: string }>`
    select address
    from email.suppressions
    where address like '%@racetest.example'
    order by address
  `.all().map((row) => row.address);
}

/* A permanent bounce of a message this database has no row for. */
function bounce(addresses: string[]): SesEvent {
  return {
    eventType: "Bounce",
    bounce: {
      bounceType: "Permanent",
      bouncedRecipients: addresses.map((emailAddress) => ({ emailAddress })),
    },
  };
}

function complaint(addresses: string[]): SesEvent {
  return {
    eventType: "Complaint",
    complaint: {
      complainedRecipients: addresses.map((emailAddress) => ({ emailAddress })),
    },
  };
}

/* Handles one event and returns the error it threw, or "" for none, so one
   racer's error does not stop the others. */
async function errorOf(event: SesEvent): Promise<string> {
  try {
    await handleEvent(event);
  } catch (error) {
    return String(error);
  }

  return "";
}

/* Handles the events at the same time, each in its own database
   transaction, and returns the errors thrown. */
async function race(events: SesEvent[]): Promise<string[]> {
  const errors = await Promise.all(events.map((event) => errorOf(event)));

  return errors.filter((error) => error !== "");
}

/* The same addresses in each event, first to last in one and last to first
   in the next. Suppressed in the order listed, an event that holds the
   first address and one that holds the last each wait for the other, and
   Postgres stops one of them with "deadlock detected". */
function oppositeOrders(eventOf: (addresses: string[]) => SesEvent): SesEvent[] {
  const backward = [...ADDRESSES].reverse();

  return Array.from({ length: RACERS }, (unused, at) => eventOf(at % 2 === 0 ? ADDRESSES : backward));
}

/* The tests are nested in one block so they run one after another: they
   share the rows at racetest.example. */
test("notifications at the same moment", () => {
  test("bounces that list the same addresses in opposite orders all commit, and each address is suppressed once", async () => {
    cleanUp();

    const bounces: string[] = [];

    configure(OPTIONS, { onBounced: (event) => { bounces.push(event.address); } });

    try {
      equal(await race(oppositeOrders(bounce)), []);
      equal(suppressed(), ADDRESSES);

      // With no message to record the bounce on, the hook is told of an
      // address when it is added to the list, so once for each address.
      equal([...bounces].sort(), ADDRESSES);
    } finally {
      cleanUp();
    }
  });

  test("complaints that list the same addresses in opposite orders all commit, and each address is suppressed once", async () => {
    cleanUp();

    try {
      equal(await race(oppositeOrders(complaint)), []);
      equal(suppressed(), ADDRESSES);
    } finally {
      cleanUp();
    }
  });
});
