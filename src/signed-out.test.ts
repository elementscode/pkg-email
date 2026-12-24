import { ForbiddenError, Request, Response, db, equal, session, test } from "@elements/app";
import { configure } from "./configure";
import { WebhookOutcome, receiveNotification } from "./events";
import loadMessages from "./pages/messages";
import loadSuppressions from "./pages/suppressions";
import loadUnsubscribe from "./pages/unsubscribe";
import * as rpc from "./rpc";
import { isSubscribed, isSuppressed, suppress } from "./services";
import { signToken } from "./token";

/* Every address here is invented, and no mail server is called. */

const STAFF = "0193e4a0-0000-7000-8000-00000000a001";

const REQ = { params: {}, query: {} } as unknown as Request;
const RES = { status: () => RES } as unknown as Response;

/* A hook that allows every action, which an app must never pass. The
   package still refuses a person who is not signed in. */
function allowEverything(): void {
  configure({ signingSecret: "secret-one" }, { authorize: () => true });
}

function signOut(): void {
  if (session.isLoggedIn()) {
    session.logout();
  }
}

/* Whether the call throws the ForbiddenError with no message. */
async function forbidden(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ForbiddenError && error.message === "";
  }

  return false;
}

function rowCounts(): number[] {
  const row = db.query<{ messages: number; suppressions: number; subscriptions: number }>`
    select
      (select count(*)::int from email.messages) as messages,
      (select count(*)::int from email.suppressions) as suppressions,
      (select count(*)::int from email.subscriptions) as subscriptions
  `.first()!;

  return [row.messages, row.suppressions, row.subscriptions];
}

/*
 * Every @rpc function of the package, every page's load and the one route,
 * each with whether a person who is not signed in may call it. The two
 * @rpc functions of the unsubscribe page and the page itself take the
 * signed token of an unsubscribe link, and the route verifies Amazon's
 * signature, so those four are public. A new @rpc function fails the first
 * test until it has a row here.
 */
const SUPPRESSED = `held.${crypto.randomUUID().slice(0, 8)}@signedout.example`;
const ADDED = `added.${crypto.randomUUID().slice(0, 8)}@signedout.example`;

const RPC_FUNCTIONS: Record<string, { open: boolean; call: (id: string) => unknown }> = {
  removeSuppression: { open: false, call: (id) => rpc.removeSuppression(id) },
  addSuppression: { open: false, call: () => rpc.addSuppression(ADDED) },
  unsubscribeWithToken: { open: true, call: () => rpc.unsubscribeWithToken("not a token") },
  resubscribeWithToken: { open: true, call: () => rpc.resubscribeWithToken("not a token") },
};

const PAGES: Record<string, { open: boolean; call: () => unknown }> = {
  messages: { open: false, call: () => loadMessages(REQ, RES) },
  suppressions: { open: false, call: () => loadSuppressions(REQ, RES) },
  unsubscribe: { open: true, call: () => loadUnsubscribe(REQ, RES) },
};

/* The tests are nested in one block so they run one after another: they
   share the hooks that configure() sets and the session. */
test("a person who is not signed in", () => {
  test("the table names every @rpc function of the package", () => {
    equal(Object.keys(rpc).sort(), Object.keys(RPC_FUNCTIONS).sort());
  });

  test("is refused by every @rpc function and page that is not public, with a hook that allows everything, and nothing is written", async () => {
    allowEverything();
    signOut();

    const { suppression } = suppress(SUPPRESSED);
    const before = rowCounts();

    for (const [name, each] of Object.entries(RPC_FUNCTIONS)) {
      equal([name, await forbidden(() => each.call(suppression.id))], [name, !each.open]);
    }

    for (const [name, each] of Object.entries(PAGES)) {
      equal([name, await forbidden(each.call)], [name, !each.open]);
    }

    equal(rowCounts(), before);
    equal(isSuppressed(SUPPRESSED), true);
    equal(isSuppressed(ADDED), false);
  });

  test("uses an unsubscribe link, whose signed token is the permission", () => {
    allowEverything();
    signOut();

    const address = `reader.${crypto.randomUUID().slice(0, 8)}@signedout.example`;
    const token = signToken({ address, topic: "newsletter" });

    equal(loadUnsubscribe({ params: { token }, query: {} } as unknown as Request, RES).valid, true);
    equal(rpc.unsubscribeWithToken(token).address, address);
    equal(isSubscribed(address, "newsletter"), false);
    equal(rpc.resubscribeWithToken(token).address, address);
    equal(isSubscribed(address, "newsletter"), true);
  });

  test("is refused by the Amazon SNS route for a notification with no valid signature", async () => {
    allowEverything();
    signOut();

    const before = rowCounts();
    const body = JSON.stringify({ Type: "Notification", Message: "{}", TopicArn: "arn:aws:sns:us-east-1:1:x" });

    equal(await receiveNotification(body), WebhookOutcome.Refused);
    equal(rowCounts(), before);
  });

  test("the same calls are allowed once a person is signed in", async () => {
    allowEverything();
    session.login(STAFF);

    equal(await forbidden(() => loadMessages(REQ, RES)), false);
    equal(await forbidden(() => loadSuppressions(REQ, RES)), false);
    equal(rpc.addSuppression(ADDED).address, ADDED);

    signOut();
  });
});
