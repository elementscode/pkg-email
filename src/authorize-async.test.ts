import { Request, Response, test, equal } from "@elements/app";
import { EmailOptions, configure } from "./configure";
import { EmailAction, MessageKind, MessageStatus, OutgoingMessage } from "./models";
import loadMessages from "./pages/messages";
import loadSuppressions from "./pages/suppressions";
import { addSuppression, removeSuppression } from "./rpc";
import { deliver, findMessage, isSuppressed, send, suppress } from "./services";

/* Every address here is invented, and no mail server is called. */

const OPTIONS: EmailOptions = {
  live: true,
  fromAddress: "hello@example.com",
  fromName: "Example Co",
  signingSecret: "secret-one",
  baseUrl: "https://app.example.com",
  brandName: "Example Co",
};

const REQ = { params: {}, query: {} } as unknown as Request;
const RES = {} as Response;

const REFUSED = "refused after a wait";

/* An authorize hook that answers late, as one that reads the user's roles
   from the database does. It refuses the actions it is given and allows
   the others. */
function refuseLater(...refused: EmailAction[]): (asked: EmailAction) => Promise<void> {
  return async (asked) => {
    await Promise.resolve();

    if (refused.includes(asked)) {
      throw new Error(REFUSED);
    }
  };
}

/** The message of what the call throws, or "" when it throws nothing. */
async function thrown(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    return (error as Error).message;
  }

  return "";
}

/* The tests are nested in one block so they run one after another: they
   share the hooks that configure() sets. */
test("async hooks", () => {
  test("an authorize hook that refuses after a wait refuses both pages and both functions, and nothing is written", async () => {
    const { suppression } = suppress("ada@example.com");

    configure(OPTIONS, { authorize: refuseLater(EmailAction.ReadLog, EmailAction.ManageSuppressions) });

    equal(await thrown(() => loadMessages(REQ, RES)), REFUSED);
    equal(await thrown(() => loadSuppressions(REQ, RES)), REFUSED);
    equal(await thrown(() => addSuppression("bob@example.com")), REFUSED);
    equal(await thrown(() => removeSuppression(suppression.id, "A mistake")), REFUSED);

    equal(isSuppressed("bob@example.com"), false);
    equal(isSuppressed("ada@example.com"), true);
  });

  test("the suppressions page says the session may not manage them when the hook refuses after a wait", async () => {
    configure(OPTIONS, { authorize: refuseLater(EmailAction.ManageSuppressions) });

    equal(loadSuppressions(REQ, RES).canManage, false);

    configure(OPTIONS, { authorize: refuseLater() });

    equal(loadSuppressions(REQ, RES).canManage, true);
  });

  test("a transport that fails after a wait records the message as failed and throws again", async () => {
    configure(OPTIONS, {
      transport: async () => {
        await Promise.resolve();

        throw new Error("454 Throttling failure");
      },
    });

    const fields: OutgoingMessage = {
      to: "ada@example.com",
      subject: "Reset your password",
      html: "<p>Open the link.</p>",
      text: "Open the link.",
      kind: MessageKind.Transactional,
      idempotencyKey: "async-hooks:1",
    };

    const result = send(fields);

    equal(await thrown(() => deliver(result.message.id, fields.html, fields.text)), "454 Throttling failure");

    const failed = findMessage(result.message.id);

    equal(failed?.status, MessageStatus.Failed);
    equal(failed?.error, "454 Throttling failure");
    equal(failed?.sentAt, null);
  });
});
