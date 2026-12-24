import { ValidationError, equal, session, test } from "@elements/app";
import { configure } from "./configure";
import { isEmailAddress } from "./address";
import * as email from "./index";
import { MessageKind, OutgoingMessage, SendOutcome } from "./models";
import { mailFor } from "./outgoing";
import { addSuppression } from "./rpc";
import { findMessageByKey, isSuppressed, send } from "./services";

/* Every address here is invented, and no mail server is called. */

const OPTIONS = { signingSecret: "secret-one", fromAddress: "hello@example.com", fromName: "Example Co" };

/* The subjects of the bodies email() read: a body that was read was sent. */
let sent: string[] = [];

function message(key: string, fields: Partial<OutgoingMessage>): OutgoingMessage {
  return {
    to: "ada@mailboxtest.example",
    subject: "Your receipt",
    kind: MessageKind.Transactional,
    idempotencyKey: `mailbox:${key}:${crypto.randomUUID()}`,
    body: {
      toHtml: () => {
        sent.push(key);

        return "<p>receipt</p>";
      },
      toText: () => "receipt",
    },
    ...fields,
  };
}

async function invalid(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ValidationError;
  }

  return false;
}

/* Text that is not one mailbox, each with the reason. */
const NOT_ONE_MAILBOX: Record<string, unknown> = {
  "two addresses with a comma": "a@x.test, b@evil.test",
  "two addresses with a comma and no space": "a@x.test,b@evil.test",
  "a new line and a Bcc header": "a@x.test\nBcc: x@evil.test",
  "a carriage return, a new line and a Bcc header": "a@x.test\r\nBcc: x@evil.test",
  "an array of two addresses": ["a@x.test", "b@evil.test"],
  "an array of one address": ["a@x.test"],
  "a semicolon": "a@x.test;b@evil.test",
  "a name and angle brackets": "Ada <a@x.test>",
  "a group": "team:a@x.test",
  "a comment": "a@x.test(b@evil.test)",
  "a quoted name": "\"a@evil.test\"@x.test",
  "a space inside": "a @x.test",
  "a tab inside": "a\t@x.test",
  "a null character": "a\u0000@x.test",
  "a line separator": "a@x.test\u2028b@evil.test",
  "two at signs": "a@b@x.test",
  "no at sign": "a.x.test",
  "nothing before the at sign": "@x.test",
  "nothing after the at sign": "a@",
  "255 characters": `${"a".repeat(248)}@x.test`,
  // Seven texts isEmailAddress of @elements/app answers true for.
  "the app's: a name": "Ada <a@x.test>",
  "the app's: two addresses with a space": "a@x.test b@evil.test",
  "the app's: a null character at the end": "a@x.test\u0000",
  "the app's: two at signs together": "a@@x.test",
  "the app's: nothing before the at sign": "@x.test",
  "the app's: nothing after the at sign": "a@",
  "the app's: a comment before the at sign": "a(b@evil.test)@x.test",
  "nothing": "",
  "no value": undefined,
};

/* The tests are nested in one block so they run one after another: they
   share the options that configure() sets. */
test("one mailbox for each address", () => {
  test("the package's one check accepts one address of at most 254 characters and refuses every other text", () => {
    equal(isEmailAddress("ada@example.com"), true);
    equal(isEmailAddress("ada.lovelace+news@mail.example.co.uk"), true);
    equal(isEmailAddress(`${"a".repeat(247)}@x.test`), true);

    for (const [why, text] of Object.entries(NOT_ONE_MAILBOX)) {
      equal([why, isEmailAddress(text)], [why, false]);
    }

    equal("isEmailAddress" in email, false, "the check is the package's own and is not exported");
  });

  test("text of 200,000 characters is refused by its length, by the check, by send and by addSuppression", async () => {
    const hostile = "a@" + ".".repeat(200000) + "@";
    const started = Date.now();

    configure(OPTIONS, { authorize: () => true });
    session.login("0193e4a0-0000-7000-8000-00000000c002");

    equal(isEmailAddress(hostile), false);
    equal(await invalid(() => send(message("hostile", { to: hostile }))), true);
    equal(await invalid(() => addSuppression(hostile)), true);

    equal(
      await invalid(() => send(message("link", { kind: MessageKind.Marketing, unsubscribeUrl: `https://${hostile}` }))),
      true,
    );

    equal(Date.now() - started < 1000, true);
  });

  test("send refuses a `to` that is not one mailbox, records nothing and sends nothing", async () => {
    configure(OPTIONS);
    sent = [];

    for (const [why, to] of Object.entries(NOT_ONE_MAILBOX)) {
      const refused = message(why, { to: to as string });

      equal([why, await invalid(() => send(refused))], [why, true]);
      equal([why, findMessageByKey(refused.idempotencyKey)], [why, null]);
    }

    equal(sent, []);
  });

  test("send refuses a subject with a control character, records nothing and sends nothing", async () => {
    configure(OPTIONS);
    sent = [];

    for (const subject of ["Hello\nBcc: x@evil.test", "Hello\r\nBcc: x@evil.test", "Hello\u0000", "Hello\tthere", "Hello\u2028"]) {
      const refused = message("subject", { subject });

      equal([subject, await invalid(() => send(refused))], [subject, true]);
      equal(findMessageByKey(refused.idempotencyKey), null);
    }

    equal(sent, []);
  });

  test("send gives email() one address as text, and a from header with one name and one address", () => {
    configure({ ...OPTIONS, fromName: "Example\r\nBcc: x@evil.test \"Co\" <y@evil.test>" });
    sent = [];

    const one = message("one", { to: " Ada@MailboxTest.example " });
    const result = send(one);
    const mail = mailFor(result.message.id, { ...one, to: result.message.address });

    equal(result.outcome, SendOutcome.Sent);
    equal(sent, ["one"]);
    equal(mail.to, "ada@mailboxtest.example");
    equal(mail.from, "\"ExampleBcc: x@evil.test Co y@evil.test\" <hello@example.com>");
  });

  test("configure refuses a fromAddress or a replyTo that is not one mailbox, and keeps the options before it", async () => {
    configure(OPTIONS);

    for (const [why, address] of Object.entries(NOT_ONE_MAILBOX)) {
      if (typeof address !== "string" || address === "") {
        continue;
      }

      equal([why, await invalid(() => configure({ ...OPTIONS, fromAddress: address }))], [why, true]);
      equal([why, await invalid(() => configure({ ...OPTIONS, replyTo: address }))], [why, true]);
    }

    equal(mailFor("id", message("kept", {})).from, "\"Example Co\" <hello@example.com>");
  });

  test("a marketing message's unsubscribe link has no angle bracket and no comma", async () => {
    configure(OPTIONS);
    sent = [];

    const links = [
      "https://app.example/u/token>,<mailto:x@evil.test",
      "https://app.example/u/token>",
      "https://app.example/u/<token",
      "https://app.example/u/token,https://evil.test/u",
    ];

    for (const unsubscribeUrl of links) {
      const refused = message("link", { kind: MessageKind.Marketing, unsubscribeUrl });

      equal([unsubscribeUrl, await invalid(() => send(refused))], [unsubscribeUrl, true]);
      equal(findMessageByKey(refused.idempotencyKey), null);
    }

    equal(sent, []);
  });

  test("addSuppression refuses an address that is not one mailbox and adds nothing", async () => {
    configure(OPTIONS, { authorize: () => true });
    session.login("0193e4a0-0000-7000-8000-00000000c001");

    equal(await invalid(() => addSuppression("a@mailboxtest.example, b@evil.test")), true);
    equal(await invalid(() => addSuppression("a@mailboxtest.example\nBcc: x@evil.test")), true);
    equal(isSuppressed("a@mailboxtest.example"), false);
    equal(isSuppressed("a@mailboxtest.example, b@evil.test"), false);
  });
});
