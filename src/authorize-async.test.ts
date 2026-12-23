import { ForbiddenError, Request, Response, test, equal } from "@elements/app";
import { EmailOptions, configure } from "./configure";
import { EmailAction, MessageKind, MessageStatus, OutgoingMessage } from "./models";
import loadMessages from "./pages/messages";
import loadSuppressions from "./pages/suppressions";
import { addSuppression, removeSuppression } from "./rpc";
import { deliver, findMessage, isSuppressed, send, suppress } from "./services";

/* Every address here is invented, and no mail server is called. */

const OPTIONS: EmailOptions = {
  fromAddress: "hello@example.com",
  fromName: "Example Co",
  signingSecret: "secret-one",
  baseUrl: "https://app.example.com",
  brandName: "Example Co",
};

const REQ = { params: {}, query: {} } as unknown as Request;
const RES = {} as Response;

const REFUSED = "refused after a wait";

/* Whether the call throws the ForbiddenError with no message that the
   package throws when the hook's answer is not true. */
async function forbidden(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ForbiddenError && error.message === "";
  }

  return false;
}

/* An authorize hook that answers late, as one that reads the user's roles
   from the database does. It refuses the actions it is given and allows
   the others. */
function refuseLater(...refused: EmailAction[]): (asked: EmailAction) => Promise<boolean> {
  return async (asked) => {
    await Promise.resolve();

    if (refused.includes(asked)) {
      throw new Error(REFUSED);
    }

    return true;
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
    equal(await thrown(() => removeSuppression(suppression.id)), REFUSED);

    equal(isSuppressed("bob@example.com"), false);
    equal(isSuppressed("ada@example.com"), true);
  });

  test("the suppressions page says the session may not manage them when the hook refuses after a wait", async () => {
    configure(OPTIONS, { authorize: refuseLater(EmailAction.ManageSuppressions) });

    equal(loadSuppressions(REQ, RES).canManage, false);

    configure(OPTIONS, { authorize: refuseLater() });

    equal(loadSuppressions(REQ, RES).canManage, true);
  });

  test("a hook that returns nothing is refused", async () => {
    // An app written before the hook had to return true passes one like this.
    const nothing = (() => {}) as unknown as (asked: EmailAction) => boolean;

    configure(OPTIONS, { authorize: nothing });

    equal(await forbidden(() => loadMessages(REQ, RES)), true);
    equal(await forbidden(() => addSuppression("bob@example.com")), true);
    equal(isSuppressed("bob@example.com"), false);
  });

  test("an async hook that returns true is allowed", async () => {
    configure(OPTIONS, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    equal(await thrown(() => loadMessages(REQ, RES)), "");
    equal(loadSuppressions(REQ, RES).canManage, true);
    equal(addSuppression("carol@example.com").address, "carol@example.com");
  });

  test("an async hook that returns false is refused", async () => {
    configure(OPTIONS, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    equal(await forbidden(() => loadMessages(REQ, RES)), true);
    equal(await forbidden(() => loadSuppressions(REQ, RES)), true);
    equal(await forbidden(() => addSuppression("dave@example.com")), true);
    equal(isSuppressed("dave@example.com"), false);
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
