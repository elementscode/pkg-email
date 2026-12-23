import { Email, NotFoundError, Request, Response, ValidationError, db, test, equal } from "@elements/app";
import { createSign, generateKeyPairSync } from "#crypto";
import { EmailHooks, EmailOptions, authorize, configure, isConfigured } from "./configure";
import { WebhookOutcome, handleEvent, receiveNotification } from "./events";
import {
  BounceEvent,
  BounceKind,
  ComplaintEvent,
  EmailAction,
  MessageKind,
  MessageStatus,
  OutgoingMessage,
  SendOutcome,
  SubscriptionStatus,
  SuppressionReason,
  VENDOR,
  statusName,
} from "./models";
import loadMessages from "./pages/messages";
import { Messages as MessagesPage } from "./pages/messages/template";
import loadSuppressions from "./pages/suppressions";
import { Suppressions as SuppressionsPage } from "./pages/suppressions/template";
import loadUnsubscribe from "./pages/unsubscribe";
import { Unsubscribe as UnsubscribePage } from "./pages/unsubscribe/template";
import { MESSAGE_TAG, headersFor, preview, renderEmail } from "./render";
import { addSuppression, removeSuppression, resubscribeWithToken, unsubscribeWithToken } from "./rpc";
import {
  PAGE_SIZE,
  deliver,
  findMessage,
  findSuppression,
  isSubscribed,
  isSuppressed,
  listMessages,
  listSubscriptions,
  listSuppressions,
  recordBounced,
  recordComplained,
  recordDelivered,
  recordFailure,
  resubscribe,
  send,
  suppress,
  unsubscribe,
  unsuppress,
} from "./services";
import { SnsMessage, forgetCertificates, stringToSign } from "./sns";
import { NoSigningSecretError, readToken, signToken } from "./token";
import { EventKind, bounceKindOf, eventKindOf } from "./words";

/* Every address, id and key here is invented. Amazon SES is never called:
   a transport passed to configure() records each message it is given, the
   way billing-stripe's tests pass a fetch that answers for Stripe. */

const ADA = "0193e4a0-0000-7000-8000-000000000001";

const TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:mail-events";

const OPTIONS: EmailOptions = {
  live: true,
  fromAddress: "hello@example.com",
  fromName: "Example Co",
  configurationSet: "example-events",
  snsTopicArn: TOPIC_ARN,
  signingSecret: "secret-one",
  baseUrl: "https://app.example.com",
  path: "/email",
  brandName: "Example Co",
  accentColor: "#0f766e",
  postalAddress: "1 Example Street\nSpringfield",
  topics: { newsletter: "the newsletter" },
};

/* Sets the options and a transport that records, and returns what the
   transport was given. */
function setUp(opts: EmailOptions = {}, hooks: EmailHooks = {}): Email[] {
  const sent: Email[] = [];

  configure({ ...OPTIONS, ...opts }, {
    authorize: () => true,
    transport: (email) => {
      sent.push(email);
    },
    ...hooks,
  });

  return sent;
}

let keys = 0;

/* A transactional message with a key no other message of the test has. */
function message(fields: Partial<OutgoingMessage> = {}): OutgoingMessage {
  keys += 1;

  return {
    to: "ada@example.com",
    subject: "Reset your password",
    html: "<p>Open <a class=\"button\" href=\"https://app.example.com/reset/abc\">this link</a>.</p>",
    text: "Open this link: https://app.example.com/reset/abc",
    kind: MessageKind.Transactional,
    idempotencyKey: `test:${keys}`,
    ...fields,
  };
}

function newsletter(fields: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return message({
    subject: "December news",
    html: "<h1>December</h1><p>What changed this month.</p>",
    text: "December\n\nWhat changed this month.",
    kind: MessageKind.Marketing,
    topic: "newsletter",
    ...fields,
  });
}

/* Sends a message and runs what its job runs, and returns the row. */
function sendNow(fields: OutgoingMessage) {
  const result = send(fields);

  return deliver(result.message.id, fields.html, fields.text);
}

async function errorOf(call: () => unknown): Promise<Error | null> {
  try {
    await call();
  } catch (error) {
    return error as Error;
  }

  return null;
}

async function refused(call: () => unknown): Promise<boolean> {
  return (await errorOf(call)) !== null;
}

/* An authorize hook that refuses one action and allows the others. */
function refuse(action: EmailAction): (asked: EmailAction) => boolean {
  return (asked) => {
    if (asked === action) {
      throw new Error("refused");
    }

    return true;
  };
}

/* Amazon SES events, in the shape a configuration set publishes them. */

function tags(messageId: string): Record<string, string[]> {
  return { [MESSAGE_TAG]: [messageId] };
}

function deliveryEvent(messageId: string, vendorId: string = "ses-0001") {
  return {
    eventType: "Delivery",
    mail: { messageId: vendorId, destination: ["ada@example.com"], tags: tags(messageId) },
    delivery: { timestamp: "2026-12-23T10:00:05.000Z" },
  };
}

function bounceEvent(messageId: string | null, type: string, address: string = "ada@example.com") {
  return {
    eventType: "Bounce",
    mail: {
      messageId: "ses-0002",
      destination: [address],
      tags: messageId === null ? {} : tags(messageId),
    },
    bounce: {
      bounceType: type,
      timestamp: "2026-12-23T10:00:06.000Z",
      bouncedRecipients: [{ emailAddress: address, diagnosticCode: "smtp; 550 5.1.1 user unknown" }],
    },
  };
}

function complaintEvent(messageId: string | null, address: string = "ada@example.com") {
  return {
    eventType: "Complaint",
    mail: {
      messageId: "ses-0003",
      destination: [address],
      tags: messageId === null ? {} : tags(messageId),
    },
    complaint: {
      timestamp: "2026-12-23T11:00:00.000Z",
      complainedRecipients: [{ emailAddress: address }],
    },
  };
}

/* A key pair made here stands in for Amazon's SNS signing key. */
const AMAZON = generateKeyPairSync("rsa", { modulusLength: 2048 });

const PEM = AMAZON.publicKey.export({ type: "spki", format: "pem" }) as string;

function snsBody(fields: Partial<SnsMessage>): string {
  const unsigned: SnsMessage = {
    Type: "Notification",
    MessageId: "11111111-2222-3333-4444-555555555555",
    TopicArn: TOPIC_ARN,
    Message: "",
    Timestamp: "2026-12-23T10:00:00.000Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
    ...fields,
  };

  const signature = createSign("RSA-SHA256").update(stringToSign(unsigned), "utf8").sign(AMAZON.privateKey, "base64");

  return JSON.stringify({ ...unsigned, Signature: fields.Signature ?? signature });
}

/* A page's load function is given a request and a response. */

function request(fields: { query?: Record<string, string>; token?: string; method?: string } = {}): Request {
  return {
    method: fields.method ?? "GET",
    query: fields.query ?? {},
    params: { ...fields.query, token: fields.token },
  } as unknown as Request;
}

interface FakeResponse {
  statusCode: number;
  status(code: number): FakeResponse;
}

function response(): Response & FakeResponse {
  const res: FakeResponse = {
    statusCode: 200,
    status(code: number) {
      res.statusCode = code;

      return res;
    },
  };

  return res as unknown as Response & FakeResponse;
}

/* The text of a rendered template, without the comments the renderer
   writes between the parts of a sentence. */
function words(html: string): string {
  return html.replace(/<!--.*?-->/g, "");
}

/* The tests are nested in one block so they run one after another: they
   share what configure() sets. */
test("email", () => {
  test("configure", () => {
    test("isConfigured is the live option, and false when none was passed", () => {
      configure();
      equal(isConfigured(), false);

      configure({ live: true });
      equal(isConfigured(), true);
    });

    test("an accent color that is not six hex digits after a # throws", async () => {
      equal(await errorOf(() => configure({ accentColor: "red" })) instanceof ValidationError, true);
      equal(await errorOf(() => configure({ accentColor: "#fff; } body { display: none" })) instanceof ValidationError, true);
      equal(await errorOf(() => configure({ accentColor: "#0F766E" })), null);
    });
  });

  test("send", () => {
    test("a message is recorded as queued, with its address in lower case, and nothing is sent yet", () => {
      const sent = setUp();

      const result = send(message({ to: " Ada@Example.com ", userId: ADA }));

      equal(result.outcome, SendOutcome.Queued);
      equal(result.message.status, MessageStatus.Queued);
      equal(result.message.address, "ada@example.com");
      equal(result.message.userId, ADA);
      equal(result.message.subject, "Reset your password");
      equal(result.message.kind, MessageKind.Transactional);
      equal(result.message.topic, null);
      equal(result.message.sentAt, null);
      equal(result.message.vendorId, null);
      equal(sent.length, 0);
    });

    test("the body of a message is not written to email.messages", () => {
      setUp();

      const result = send(message({ html: "<p>body-marker-html</p>", text: "body-marker-text" }));

      const row = db.query<{ row: string }>`
        select to_jsonb(m)::text as row
        from email.messages m
        where id = ${result.message.id}
      `.firstOrThrow("message not found").row;

      equal(row.includes("body-marker"), false);
      equal(row.includes("Reset your password"), true);
    });

    test("a second send with the same idempotency key returns the first row and records nothing", () => {
      setUp();

      const first = send(message({ idempotencyKey: "reset:1" }));
      const second = send(message({ idempotencyKey: "reset:1", subject: "Another subject" }));

      equal(first.outcome, SendOutcome.Queued);
      equal(second.outcome, SendOutcome.Duplicate);
      equal(second.message.id, first.message.id);
      equal(second.message.subject, "Reset your password");
      equal(listMessages().total, 1);
    });

    test("a message to a suppressed address is recorded as suppressed and is never sent", () => {
      const sent = setUp();

      suppress("ada@example.com");

      const fields = message({ to: "ADA@example.com" });
      const result = send(fields);

      equal(result.outcome, SendOutcome.Suppressed);
      equal(result.message.status, MessageStatus.Suppressed);
      equal(result.message.suppressedAt instanceof Date, true);

      // Its job was not scheduled. Were one to run, it sends nothing.
      equal(deliver(result.message.id, fields.html, fields.text).status, MessageStatus.Suppressed);
      equal(sent.length, 0);
    });

    test("a marketing message to an address unsubscribed from its topic is recorded as unsubscribed", () => {
      const sent = setUp();

      unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      const result = send(newsletter());

      equal(result.outcome, SendOutcome.Unsubscribed);
      equal(result.message.status, MessageStatus.Unsubscribed);
      equal(result.message.unsubscribedAt instanceof Date, true);
      equal(sent.length, 0);
    });

    test("an address unsubscribed from one topic still gets another topic and marketing mail with no topic", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(send(newsletter({ topic: "product-updates" })).outcome, SendOutcome.Queued);
      equal(send(newsletter({ topic: undefined })).outcome, SendOutcome.Queued);
    });

    test("an address unsubscribed from all marketing mail gets no marketing message of any topic", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: null });

      equal(send(newsletter()).outcome, SendOutcome.Unsubscribed);
      equal(send(newsletter({ topic: "product-updates" })).outcome, SendOutcome.Unsubscribed);
      equal(send(newsletter({ topic: undefined })).outcome, SendOutcome.Unsubscribed);
    });

    test("a transactional message is sent to an address that has unsubscribed from everything", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: null });
      unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(send(message()).outcome, SendOutcome.Queued);
      equal(send(message({ topic: "newsletter" })).outcome, SendOutcome.Queued);
    });

    test("a suppressed address is refused before its subscriptions are read", () => {
      setUp();

      suppress("ada@example.com");
      unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(send(newsletter()).outcome, SendOutcome.Suppressed);
    });

    test("a package that does not import this one passes send as its hook and names the kind by its label", () => {
      setUp();

      /* The message type a feature package declares for its own hook. */
      interface FeatureMessage {
        to: string;
        subject: string;
        html: string;
        text: string;
        kind: "transactional" | "marketing";
        topic?: string;
        userId?: string;
        idempotencyKey: string;
      }

      const sendEmail: (message: FeatureMessage) => unknown = send;

      sendEmail({
        to: "ada@example.com",
        subject: "December news",
        html: "<p>News</p>",
        text: "News",
        kind: "marketing",
        topic: "newsletter",
        idempotencyKey: "issue:12:ada",
      });

      const row = listMessages().messages[0];

      equal(row.kind, MessageKind.Marketing);
      equal(row.topic, "newsletter");
      equal(row.idempotencyKey, "issue:12:ada");
    });

    test("a message with no address, two addresses, no subject, no key or a topic that is not a key throws", async () => {
      setUp();

      equal(await errorOf(() => send(message({ to: "" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ to: "ada" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ to: "a@example.com, b@example.com" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ to: "Ada <ada@example.com>" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ subject: " " }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ subject: "one\r\nBcc: x@example.com" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ idempotencyKey: "" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ topic: "News Letter" }))) instanceof ValidationError, true);
      equal(await errorOf(() => send(message({ kind: "other" as MessageKind }))) instanceof ValidationError, true);
      equal(listMessages().total, 0);
    });

    test("with no signing secret, a marketing message throws and a transactional one is queued", async () => {
      setUp({ signingSecret: null });

      equal(await errorOf(() => send(newsletter())) instanceof NoSigningSecretError, true);
      equal(listMessages().total, 0);
      equal(send(message()).outcome, SendOutcome.Queued);
    });
  });

  test("deliver", () => {
    test("a queued message is given to the transport inside the layout and recorded as sent", () => {
      const sent = setUp();

      const row = sendNow(message());

      equal(row.status, MessageStatus.Sent);
      equal(row.sentAt instanceof Date, true);
      equal(row.error, null);
      equal(sent.length, 1);

      const email = sent[0];

      equal(email.to, ["ada@example.com"]);
      equal(email.from, "\"Example Co\" <hello@example.com>");
      equal(email.subject, "Reset your password");
      equal(email.html.includes("https://app.example.com/reset/abc"), true);
      equal(email.html.includes("Example Co"), true);
      equal(email.html.includes("1 Example Street"), true);
      equal(email.html.includes("#0f766e"), true);
      equal(email.html.includes("<script"), false);
      equal(email.text, "Open this link: https://app.example.com/reset/abc\n\n-- \nExample Co\n1 Example Street\nSpringfield\n");
    });

    test("every message names its row and the configuration set in the Amazon SES headers", () => {
      const sent = setUp();

      const row = sendNow(message());

      equal(sent[0].headers["X-SES-MESSAGE-TAGS"], `${MESSAGE_TAG}=${row.id}`);
      equal(sent[0].headers["X-SES-CONFIGURATION-SET"], "example-events");
    });

    test("with no configuration set, the header is left out", () => {
      setUp({ configurationSet: "" });

      equal("X-SES-CONFIGURATION-SET" in headersFor("id", null), false);
    });

    test("a transactional message has no unsubscribe link and no List-Unsubscribe header", () => {
      const sent = setUp();

      sendNow(message());

      equal("List-Unsubscribe" in sent[0].headers, false);
      equal("List-Unsubscribe-Post" in sent[0].headers, false);
      equal(sent[0].html.includes("Unsubscribe"), false);
      equal(sent[0].text.includes("Unsubscribe"), false);
    });

    test("a marketing message has a signed unsubscribe link in its headers, its HTML and its text", () => {
      const sent = setUp();

      sendNow(newsletter());

      const token = signToken({ address: "ada@example.com", topic: "newsletter" });
      const link = `https://app.example.com/email/unsubscribe/${token}`;

      equal(sent[0].headers["List-Unsubscribe"], `<${link}>`);
      equal(sent[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
      equal(sent[0].html.includes(`href='${link}'`), true);
      equal(sent[0].text.endsWith(`Unsubscribe: ${link}\n`), true);
      equal(readToken(token), { address: "ada@example.com", topic: "newsletter" });
    });

    test("the layout shows the logo with the brand's name as its alt text when a logo is set", () => {
      setUp({ logoUrl: "https://cdn.example.com/logo.png", logoWidth: 120 });

      const html = renderEmail("id", message()).html;

      equal(html.includes("src='https://cdn.example.com/logo.png'"), true);
      equal(html.includes("alt='Example Co'"), true);
      equal(html.includes("width='120'"), true);
    });

    test("the sender's HTML is written into the layout as it is, and the subject is escaped", () => {
      setUp();

      const html = renderEmail("id", message({ subject: "Tom & <Jerry>", html: "<p>Hello <b>Ada</b></p>" })).html;

      equal(html.includes("<p>Hello <b>Ada</b></p>"), true);
      equal(html.includes("<title>Tom &amp; &lt;Jerry></title>"), true);
    });

    test("preview is the layout around a message, for a route to return, and records nothing", () => {
      setUp();

      const page = preview(newsletter()).toHtml();

      equal(page.includes("<h1>December</h1>"), true);
      equal(page.includes("Example Co"), true);
      equal(page.includes("/email/unsubscribe/"), true);
      equal(listMessages().total, 0);
    });

    test("with no from address, the message leaves from to the app's email config", () => {
      setUp({ fromAddress: null });

      equal(renderEmail("id", message()).from, "");
    });

    test("a message delivered twice is sent once", () => {
      const sent = setUp();

      const fields = message();
      const result = send(fields);

      deliver(result.message.id, fields.html, fields.text);

      const again = deliver(result.message.id, fields.html, fields.text);

      equal(again.status, MessageStatus.Sent);
      equal(sent.length, 1);
    });

    test("an address suppressed between send and the job is not sent to", () => {
      const sent = setUp();

      const fields = message();
      const result = send(fields);

      suppress("ada@example.com");

      equal(deliver(result.message.id, fields.html, fields.text).status, MessageStatus.Suppressed);
      equal(sent.length, 0);
    });

    test("an address that unsubscribes between send and the job gets no marketing message", () => {
      const sent = setUp();

      const fields = newsletter();
      const result = send(fields);

      unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(deliver(result.message.id, fields.html, fields.text).status, MessageStatus.Unsubscribed);
      equal(sent.length, 0);
    });

    test("a transport that throws records the message as failed with the error and throws again", async () => {
      setUp({}, {
        transport: () => {
          throw new Error("454 Throttling failure");
        },
      });

      const fields = message();
      const result = send(fields);
      const error = await errorOf(() => deliver(result.message.id, fields.html, fields.text));

      equal(error?.message, "454 Throttling failure");

      const failed = findMessage(result.message.id);

      equal(failed?.status, MessageStatus.Failed);
      equal(failed?.error, "454 Throttling failure");
      equal(failed?.failedAt instanceof Date, true);
      equal(failed?.sentAt, null);
    });

    test("a failed message that is tried again and accepted is sent, and its error is cleared", async () => {
      setUp({}, {
        transport: () => {
          throw new Error("connection refused");
        },
      });

      const fields = message();
      const result = send(fields);

      await errorOf(() => deliver(result.message.id, fields.html, fields.text));

      const sent = setUp();
      const row = deliver(result.message.id, fields.html, fields.text);

      equal(row.status, MessageStatus.Sent);
      equal(row.error, null);
      equal(row.failedAt, null);
      equal(sent.length, 1);
    });

    test("with live false, the message is given to the transport and recorded as not configured", () => {
      const sent = setUp({ live: false });

      const row = sendNow(message());

      equal(isConfigured(), false);
      equal(row.status, MessageStatus.NotConfigured);
      equal(row.notConfiguredAt instanceof Date, true);
      equal(row.sentAt, null);
      equal(sent.length, 1);
      equal(statusName(row.status), "Not sent");
    });

    test("with live false and no transport hook, Elements logs the message and nothing throws", () => {
      configure({ ...OPTIONS, live: false });

      const row = sendNow(message());

      equal(row.status, MessageStatus.NotConfigured);
    });

    test("an id no message has throws a not-found error", async () => {
      setUp();

      const error = await errorOf(() => deliver("0193e4a0-0000-7000-8000-00000000ffff", "", ""));

      equal(error instanceof NotFoundError, true);
    });
  });

  test("status", () => {
    test("each state is told from the times a message has, the furthest first", () => {
      setUp();

      const row = sendNow(message());

      equal(row.status, MessageStatus.Sent);
      equal(recordDelivered(row.id)?.status, MessageStatus.Delivered);
      equal(recordBounced(row.id, BounceKind.Transient)?.message.status, MessageStatus.Bounced);
      equal(recordComplained(row.id)?.message.status, MessageStatus.Complained);
    });

    test("a failure recorded for a queued message makes it failed", () => {
      setUp();

      const result = send(message());

      equal(recordFailure(result.message.id, "timeout")?.status, MessageStatus.Failed);
    });

    test("a second report of a delivery keeps the first time", () => {
      setUp();

      const row = sendNow(message());
      const first = recordDelivered(row.id, new Date("2026-12-23T10:00:00Z"));
      const second = recordDelivered(row.id, new Date("2026-12-24T10:00:00Z"));

      equal(first?.deliveredAt?.toISOString(), "2026-12-23T10:00:00.000Z");
      equal(second?.deliveredAt?.toISOString(), "2026-12-23T10:00:00.000Z");
    });

    test("the database refuses a status written by hand, because the state is told from the times", async () => {
      setUp();

      const id = send(message()).message.id;

      const error = await errorOf(() => db.query`
        update email.messages
        set status = 'sent'
        where id = ${id}
      `);

      equal(error?.message.includes("can only be updated to DEFAULT"), true);
    });

    test("the database refuses a bounce time with no bounce kind", async () => {
      setUp();

      const id = send(message()).message.id;

      const error = await errorOf(() => db.query`
        update email.messages
        set bouncedAt = now()
        where id = ${id}
      `);

      equal(error?.message.includes("messages_bounce_kind"), true);
    });

    test("the database refuses a vendor id with no vendor", async () => {
      setUp();

      const id = send(message()).message.id;

      const error = await errorOf(() => db.query`
        update email.messages
        set vendorId = 'ses-1'
        where id = ${id}
      `);

      equal(error?.message.includes("messages_vendor_pair"), true);
    });

    test("the database refuses a second suppression row for one address", async () => {
      setUp();

      suppress("ada@example.com");

      const error = await errorOf(() => db.query`
        insert into email.suppressions (
          address,
          reason
        ) values (
          'ada@example.com',
          'manual'
        )
      `);

      equal(error?.message.includes("suppressions_address"), true);
    });
  });

  test("events", () => {
    test("a delivery event marks the message delivered and records the id Amazon SES gave it", async () => {
      setUp();

      const row = sendNow(message());

      await handleEvent(deliveryEvent(row.id, "ses-abc"));

      const after = findMessage(row.id);

      equal(after?.status, MessageStatus.Delivered);
      equal(after?.deliveredAt?.toISOString(), "2026-12-23T10:00:05.000Z");
      equal(after?.vendor, VENDOR);
      equal(after?.vendorId, "ses-abc");
    });

    test("an event with no tag is matched by the id Amazon SES gave the message", async () => {
      setUp();

      const row = sendNow(message());

      await handleEvent(deliveryEvent(row.id, "ses-0003"));
      await handleEvent(complaintEvent(null));

      equal(findMessage(row.id)?.status, MessageStatus.Complained);
    });

    test("a notification set on an identity, which names its kind in notificationType, is handled the same", async () => {
      setUp();

      const row = sendNow(message());
      const { eventType, ...rest } = deliveryEvent(row.id);

      await handleEvent({ ...rest, notificationType: eventType });

      equal(findMessage(row.id)?.status, MessageStatus.Delivered);
    });

    test("a permanent bounce marks the message bounced, suppresses the address and calls onBounced once", async () => {
      const bounces: BounceEvent[] = [];

      setUp({}, { onBounced: (event) => { bounces.push(event); } });

      const row = sendNow(message());

      await handleEvent(bounceEvent(row.id, "Permanent"));

      const after = findMessage(row.id);
      const suppression = findSuppression("ada@example.com");

      equal(after?.status, MessageStatus.Bounced);
      equal(after?.bounceKind, BounceKind.Permanent);
      equal(after?.bouncedAt?.toISOString(), "2026-12-23T10:00:06.000Z");
      equal(after?.error, "smtp; 550 5.1.1 user unknown");
      equal(suppression?.reason, SuppressionReason.Bounce);
      equal(suppression?.messageId, row.id);
      equal(bounces.length, 1);
      equal(bounces[0].address, "ada@example.com");
      equal(bounces[0].kind, BounceKind.Permanent);
      equal(bounces[0].suppressed, true);
      equal(bounces[0].message?.id, row.id);

      // Amazon SNS can deliver a notification twice.
      await handleEvent(bounceEvent(row.id, "Permanent"));

      equal(bounces.length, 1);
      equal(listSuppressions().total, 1);
    });

    test("a transient bounce marks the message bounced and does not suppress the address", async () => {
      const bounces: BounceEvent[] = [];
      const sent = setUp({}, { onBounced: (event) => { bounces.push(event); } });

      const row = sendNow(message());

      await handleEvent(bounceEvent(row.id, "Transient"));

      equal(findMessage(row.id)?.status, MessageStatus.Bounced);
      equal(findMessage(row.id)?.bounceKind, BounceKind.Transient);
      equal(isSuppressed("ada@example.com"), false);
      equal(bounces[0].suppressed, false);

      // The next message to the address is sent.
      equal(sendNow(message()).status, MessageStatus.Sent);
      equal(sent.length, 2);
    });

    test("an undetermined bounce does not suppress the address", async () => {
      setUp();

      const row = sendNow(message());

      await handleEvent(bounceEvent(row.id, "Undetermined"));

      equal(findMessage(row.id)?.bounceKind, BounceKind.Undetermined);
      equal(isSuppressed("ada@example.com"), false);
    });

    test("a complaint marks the message complained, suppresses the address and calls onComplained once", async () => {
      const complaints: ComplaintEvent[] = [];
      const sent = setUp({}, { onComplained: (event) => { complaints.push(event); } });

      const row = sendNow(newsletter());

      await handleEvent(deliveryEvent(row.id));
      await handleEvent(complaintEvent(row.id));
      await handleEvent(complaintEvent(row.id));

      const after = findMessage(row.id);
      const suppression = findSuppression("ada@example.com");

      equal(after?.status, MessageStatus.Complained);
      equal(after?.complainedAt?.toISOString(), "2026-12-23T11:00:00.000Z");
      equal(after?.deliveredAt instanceof Date, true);
      equal(suppression?.reason, SuppressionReason.Complaint);
      equal(suppression?.messageId, row.id);
      equal(complaints.length, 1);
      equal(complaints[0].message?.id, row.id);

      // No mail of any kind is sent to the address after a complaint.
      equal(send(message()).outcome, SendOutcome.Suppressed);
      equal(sent.length, 1);
    });

    test("a permanent bounce of a message this database does not hold still suppresses the address", async () => {
      const bounces: BounceEvent[] = [];

      setUp({}, { onBounced: (event) => { bounces.push(event); } });

      await handleEvent(bounceEvent(null, "Permanent", "Gone@Example.com"));
      await handleEvent(bounceEvent(null, "Permanent", "Gone@Example.com"));

      const suppression = findSuppression("gone@example.com");

      equal(suppression?.reason, SuppressionReason.Bounce);
      equal(suppression?.messageId, null);
      equal(bounces.length, 1);
      equal(bounces[0].message, null);
    });

    test("a reject marks the message failed with the reason", async () => {
      setUp();

      const row = send(message()).message;

      await handleEvent({
        eventType: "Reject",
        mail: { messageId: "ses-9", tags: tags(row.id) },
        reject: { reason: "Bad content" },
      });

      equal(findMessage(row.id)?.status, MessageStatus.Failed);
      equal(findMessage(row.id)?.error, "Amazon SES rejected the message: Bad content");
    });

    test("a reject of a message Amazon SES had accepted marks it failed with the reason", async () => {
      setUp();

      const row = sendNow(message());

      equal(row.status, MessageStatus.Sent);

      await handleEvent({
        eventType: "Reject",
        mail: { messageId: "ses-10", tags: tags(row.id) },
        reject: { reason: "Bad content" },
      });

      const after = findMessage(row.id);

      equal(after?.status, MessageStatus.Failed);
      equal(after?.error, "Amazon SES rejected the message: Bad content");
      equal(after?.sentAt instanceof Date, true);
      equal(listMessages({ status: MessageStatus.Failed }).messages.some((each) => each.id === row.id), true);
      equal(listMessages({ status: MessageStatus.Sent }).messages.some((each) => each.id === row.id), false);
    });

    test("a rejected message is not sent again when its job runs a second time", async () => {
      const sent = setUp();

      const fields = message();
      const row = sendNow(fields);

      await handleEvent({
        eventType: "Reject",
        mail: { messageId: "ses-11", tags: tags(row.id) },
        reject: { reason: "Bad content" },
      });

      const again = deliver(row.id, fields.html, fields.text);

      equal(sent.length, 1);
      equal(again.status, MessageStatus.Failed);
      equal(again.error, "Amazon SES rejected the message: Bad content");
    });

    test("a send, an open and a click record nothing", async () => {
      setUp();

      const row = sendNow(message());

      await handleEvent({ eventType: "Send", mail: { messageId: "ses-1", tags: tags(row.id) } });
      await handleEvent({ eventType: "Open", mail: { messageId: "ses-1", tags: tags(row.id) } });
      await handleEvent({ eventType: "Click", mail: { messageId: "ses-1", tags: tags(row.id) } });

      equal(findMessage(row.id)?.status, MessageStatus.Sent);
      equal(findMessage(row.id)?.vendorId, null);
    });

    test("every bounce type Amazon SES documents maps to a bounce kind, and another word throws", async () => {
      equal(bounceKindOf("Permanent"), BounceKind.Permanent);
      equal(bounceKindOf("Transient"), BounceKind.Transient);
      equal(bounceKindOf("Undetermined"), BounceKind.Undetermined);
      equal(await refused(() => bounceKindOf("Soft")), true);
    });

    test("every event type Amazon SES documents maps to an event kind, and another word throws", async () => {
      equal(eventKindOf("Delivery"), EventKind.Delivery);
      equal(eventKindOf("Bounce"), EventKind.Bounce);
      equal(eventKindOf("Complaint"), EventKind.Complaint);
      equal(eventKindOf("Reject"), EventKind.Reject);
      equal(eventKindOf("Send"), EventKind.Other);
      equal(eventKindOf("Open"), EventKind.Other);
      equal(eventKindOf("Click"), EventKind.Other);
      equal(eventKindOf("Rendering Failure"), EventKind.Other);
      equal(eventKindOf("DeliveryDelay"), EventKind.Other);
      equal(eventKindOf("Subscription"), EventKind.Other);
      equal(await refused(() => eventKindOf("Explosion")), true);
      equal(await refused(() => eventKindOf("")), true);
    });
  });

  test("webhook", () => {
    /* Sets a fetch that answers with the local public key, and returns
       every address that was fetched. */
    function amazon(hooks: EmailHooks = {}): string[] {
      const fetched: string[] = [];

      forgetCertificates();

      setUp({}, {
        fetch: async (url) => {
          fetched.push(url);

          return PEM;
        },
        ...hooks,
      });

      return fetched;
    }

    test("a signed notification of a bounce is handled: the message bounces and the address is suppressed", async () => {
      amazon();

      const row = sendNow(message());
      const body = snsBody({ Message: JSON.stringify(bounceEvent(row.id, "Permanent")) });

      equal(await receiveNotification(Buffer.from(body, "utf8")), WebhookOutcome.Handled);
      equal(findMessage(row.id)?.status, MessageStatus.Bounced);
      equal(isSuppressed("ada@example.com"), true);
    });

    test("a signed subscription confirmation is confirmed by fetching its SubscribeURL", async () => {
      const fetched = amazon();

      const subscribeUrl = "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t1";

      const body = snsBody({
        Type: "SubscriptionConfirmation",
        Message: "You have chosen to subscribe to the topic.",
        Token: "t1",
        SubscribeURL: subscribeUrl,
      });

      equal(await receiveNotification(body), WebhookOutcome.Confirmed);
      equal(fetched.includes(subscribeUrl), true);
    });

    test("a signed confirmation whose SubscribeURL is at another host is refused and not fetched", async () => {
      const fetched = amazon();

      const body = snsBody({
        Type: "SubscriptionConfirmation",
        Message: "You have chosen to subscribe to the topic.",
        Token: "t1",
        SubscribeURL: "https://example.com/confirm",
      });

      equal(await receiveNotification(body), WebhookOutcome.Refused);
      equal(fetched.includes("https://example.com/confirm"), false);
    });

    test("a signed unsubscribe confirmation records nothing", async () => {
      amazon();

      const body = snsBody({
        Type: "UnsubscribeConfirmation",
        Message: "You have chosen to deactivate the subscription.",
        Token: "t1",
        SubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t1",
      });

      equal(await receiveNotification(body), WebhookOutcome.Ignored);
    });

    test("a bad signature, a certificate at another host, an unknown type and text that is not JSON are refused", async () => {
      amazon();

      const row = sendNow(message());
      const event = JSON.stringify(bounceEvent(row.id, "Permanent"));

      const badSignature = snsBody({ Message: event, Signature: "AAAA" });
      const wrongHost = snsBody({ Message: event, SigningCertURL: "https://sns.example.com/cert.pem" });
      const unknownType = snsBody({ Message: event, Type: "Surprise" });
      const otherTopic = snsBody({ Message: event, TopicArn: "arn:aws:sns:us-east-1:999999999999:other" });

      equal(await receiveNotification(badSignature), WebhookOutcome.Refused);
      equal(await receiveNotification(wrongHost), WebhookOutcome.Refused);
      equal(await receiveNotification(unknownType), WebhookOutcome.Refused);
      equal(await receiveNotification(otherTopic), WebhookOutcome.Refused);
      equal(await receiveNotification("not json"), WebhookOutcome.Refused);
      equal(await receiveNotification(event), WebhookOutcome.Refused);
      equal(findMessage(row.id)?.status, MessageStatus.Sent);
      equal(isSuppressed("ada@example.com"), false);
    });
  });

  test("suppressions", () => {
    test("suppress adds an address once, in lower case, and keeps the first reason", () => {
      setUp();

      const first = suppress(" Ada@Example.com ", SuppressionReason.Bounce);
      const second = suppress("ada@example.com", SuppressionReason.Complaint);

      equal(first.added, true);
      equal(first.suppression.address, "ada@example.com");
      equal(first.suppression.reason, SuppressionReason.Bounce);
      equal(second.added, false);
      equal(second.suppression.id, first.suppression.id);
      equal(second.suppression.reason, SuppressionReason.Bounce);
      equal(listSuppressions().total, 1);
    });

    test("an address taken off the list gets mail again, and its row is deleted", () => {
      const sent = setUp();

      const { suppression } = suppress("ada@example.com");
      const removed = unsuppress(suppression.id);

      equal(removed.id, suppression.id);
      equal(removed.address, "ada@example.com");
      equal(isSuppressed("ada@example.com"), false);
      equal(listSuppressions().total, 0);
      equal(sendNow(message()).status, MessageStatus.Sent);
      equal(sent.length, 1);
    });

    test("an address that bounces after it was removed is added again with the new reason", () => {
      setUp();

      const first = suppress("ada@example.com", SuppressionReason.Manual).suppression;

      unsuppress(first.id);

      const again = suppress("ada@example.com", SuppressionReason.Bounce);

      equal(again.added, true);
      equal(again.suppression.reason, SuppressionReason.Bounce);
      equal(listSuppressions().total, 1);
    });

    test("removing twice throws", async () => {
      setUp();

      const { suppression } = suppress("ada@example.com");

      unsuppress(suppression.id);

      equal(await errorOf(() => unsuppress(suppression.id)) instanceof NotFoundError, true);
    });

    test("the database refuses an address with a space around it", async () => {
      setUp();

      const spaced = await errorOf(() => db.query`
        insert into email.suppressions (
          address,
          reason
        ) values (
          ' ada@example.com',
          'manual'
        )
      `);

      equal(spaced?.message.includes("suppressions_address_trimmed"), true);
    });

    test("the database refuses a topic that is not lower case letters, digits and dashes", async () => {
      setUp();

      const topic = await errorOf(() => db.query`
        insert into email.subscriptions (
          address,
          topic,
          status
        ) values (
          'ada@example.com',
          'Weekly News',
          'unsubscribed'
        )
      `);

      equal(topic?.message.includes("subscriptions_topic_form"), true);
    });

    test("listSuppressions keeps the addresses that contain the text, and reads % and _ as themselves", () => {
      setUp();

      suppress("ada@example.com");
      suppress("bob_smith@example.org");
      suppress("bobxsmith@example.org");

      equal(listSuppressions().total, 3);
      equal(listSuppressions({ address: "EXAMPLE.ORG" }).total, 2);
      equal(listSuppressions({ address: "bob_" }).suppressions.map((each) => each.address), ["bob_smith@example.org"]);
      equal(listSuppressions({ address: "%" }).total, 0);
    });

    test("the list is read fifty to a page, the latest first, and a page past the end is the last page", () => {
      setUp();

      for (let i = 0; i < PAGE_SIZE + 2; i++) {
        suppress(`person-${i}@example.com`);
      }

      const first = listSuppressions();
      const second = listSuppressions({ page: 2 });
      const past = listSuppressions({ page: 9 });
      const seen = new Set([...first.suppressions, ...second.suppressions].map((each) => each.id));

      equal(first.total, PAGE_SIZE + 2);
      equal(first.pages, 2);
      equal(first.suppressions.length, PAGE_SIZE);
      equal(second.suppressions.length, 2);
      equal(seen.size, PAGE_SIZE + 2);
      equal(past.page, 2);
    });
  });

  test("subscriptions", () => {
    test("an address with no row is subscribed to everything", () => {
      setUp();

      equal(isSubscribed("ada@example.com"), true);
      equal(isSubscribed("ada@example.com", "newsletter"), true);
      equal(listSubscriptions("ada@example.com").length, 0);
    });

    test("unsubscribing from a topic leaves other topics subscribed, and doing it twice keeps one row and its time", () => {
      setUp();

      const first = unsubscribe({ address: "Ada@Example.com", topic: "newsletter" });
      const second = unsubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(first.status, SubscriptionStatus.Unsubscribed);
      equal(first.address, "ada@example.com");
      equal(second.id, first.id);
      equal(second.changedAt, first.changedAt);
      equal(isSubscribed("ada@example.com", "newsletter"), false);
      equal(isSubscribed("ada@example.com", "product-updates"), true);
      equal(isSubscribed("ada@example.com"), true);
      equal(listSubscriptions("ada@example.com").length, 1);
    });

    test("unsubscribing from all marketing mail unsubscribes every topic", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: null });

      equal(isSubscribed("ada@example.com"), false);
      equal(isSubscribed("ada@example.com", "newsletter"), false);
      equal(isSubscribed("bob@example.com", "newsletter"), true);
    });

    test("resubscribing to a topic clears the topic and the answer for all marketing mail", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: "newsletter" });
      unsubscribe({ address: "ada@example.com", topic: null });

      const row = resubscribe({ address: "ada@example.com", topic: "newsletter" });

      equal(row.status, SubscriptionStatus.Subscribed);
      equal(isSubscribed("ada@example.com", "newsletter"), true);
      equal(isSubscribed("ada@example.com"), true);
      equal(listSubscriptions("ada@example.com").map((each) => each.status), [
        SubscriptionStatus.Subscribed,
        SubscriptionStatus.Subscribed,
      ]);
    });

    test("resubscribing to all marketing mail leaves a topic the address unsubscribed from as it is", () => {
      setUp();

      unsubscribe({ address: "ada@example.com", topic: "newsletter" });
      unsubscribe({ address: "ada@example.com", topic: null });
      resubscribe({ address: "ada@example.com", topic: null });

      equal(isSubscribed("ada@example.com"), true);
      equal(isSubscribed("ada@example.com", "newsletter"), false);
    });

    test("the rpc functions of the unsubscribe page act on the address and topic of the token", async () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: "newsletter" });

      equal(unsubscribeWithToken(token).topic, "newsletter");
      equal(isSubscribed("ada@example.com", "newsletter"), false);
      equal(isSubscribed("ada@example.com", "product-updates"), true);

      equal(unsubscribeWithToken(token, true).topic, null);
      equal(isSubscribed("ada@example.com", "product-updates"), false);

      equal(resubscribeWithToken(token).status, SubscriptionStatus.Subscribed);
      equal(isSubscribed("ada@example.com", "newsletter"), true);
      equal(isSubscribed("ada@example.com", "product-updates"), true);

      equal(await errorOf(() => unsubscribeWithToken(`${token}x`)) instanceof ValidationError, true);
      equal(await errorOf(() => resubscribeWithToken("nothing")) instanceof ValidationError, true);
    });
  });

  test("the message log", () => {
    test("listMessages is newest first and filters by state and by a part of the address", () => {
      setUp();

      const first = sendNow(message({ to: "ada@example.com" }));
      const second = send(message({ to: "bob@example.org" })).message;

      suppress("cy@example.org");

      const third = send(message({ to: "cy@example.org" })).message;

      equal(listMessages().messages.map((each) => each.id), [third.id, second.id, first.id]);
      equal(listMessages().total, 3);
      equal(listMessages({ status: MessageStatus.Sent }).messages.map((each) => each.id), [first.id]);
      equal(listMessages({ status: MessageStatus.Queued }).messages.map((each) => each.id), [second.id]);
      equal(listMessages({ status: MessageStatus.Suppressed }).messages.map((each) => each.id), [third.id]);
      equal(listMessages({ status: MessageStatus.Bounced }).total, 0);
      equal(listMessages({ address: "Example.ORG" }).total, 2);
      equal(listMessages({ address: "example.org", status: MessageStatus.Queued }).total, 1);
    });

    test("the log is read fifty to a page, and a page past the end is the last page", () => {
      setUp();

      for (let i = 0; i < PAGE_SIZE + 2; i++) {
        send(message({ to: `person${i}@example.com` }));
      }

      const one = listMessages();
      const two = listMessages({ page: 2 });
      const far = listMessages({ page: 99 });

      equal(one.total, PAGE_SIZE + 2);
      equal(one.pages, 2);
      equal(one.messages.length, PAGE_SIZE);
      equal(one.messages[0].address, `person${PAGE_SIZE + 1}@example.com`);
      equal(two.messages.length, 2);
      equal(two.messages[1].address, "person0@example.com");
      equal(far.page, 2);
    });
  });

  test("pages", () => {
    test("the messages page's load reads the state, the address and the page from the query", () => {
      setUp({ path: "/mail" });

      sendNow(message({ to: "ada@example.com" }));
      send(message({ to: "bob@example.org" }));

      const all = loadMessages(request(), response());
      const sentOnly = loadMessages(request({ query: { status: "sent", q: " ada " } }), response());
      const unknown = loadMessages(request({ query: { status: "nonsense", page: "x" } }), response());

      equal(all.title, "Messages");
      equal(all.path, "/mail");
      equal(all.configured, true);
      equal(all.total, 2);
      equal(all.status, "");
      equal(sentOnly.status, MessageStatus.Sent);
      equal(sentOnly.address, "ada");
      equal(sentOnly.messages.map((each) => each.address), ["ada@example.com"]);
      equal(unknown.status, "");
      equal(unknown.total, 2);
      equal(unknown.page, 1);
    });

    test("the messages page shows each message's address, subject and state, and says when email is not live", () => {
      setUp({ live: false });

      sendNow(message({ subject: "Your receipt" }));

      const page = words(new MessagesPage({ data: loadMessages(request(), response()) }).toHtml());

      equal(page.includes("ada@example.com"), true);
      equal(page.includes("Your receipt"), true);
      equal(page.includes("Not sent"), true);
      equal(page.includes("Email is not live."), true);
      equal(page.includes("action='/email/messages'"), true);
    });

    test("the messages page of an empty log says there are no messages", () => {
      setUp();

      const page = words(new MessagesPage({ data: loadMessages(request(), response()) }).toHtml());

      equal(page.includes("No messages."), true);
      equal(page.includes("Email is not live."), false);
    });

    test("the suppressions page's load lists the addresses and says whether the session may manage them", () => {
      setUp({}, { authorize: refuse(EmailAction.ManageSuppressions) });

      suppress("ada@example.com", SuppressionReason.Bounce);

      const data = loadSuppressions(request(), response());

      equal(data.title, "Suppressions");
      equal(data.path, "/email");
      equal(data.canManage, false);
      equal(data.suppressions.map((each) => each.address), ["ada@example.com"]);
      equal(data.total, 1);
      equal(data.page, 1);
      equal(data.pages, 1);

      const readOnly = words(new SuppressionsPage({ data }).toHtml());

      equal(readOnly.includes("ada@example.com"), true);
      equal(readOnly.includes("Add address"), false);

      setUp();

      const managed = words(new SuppressionsPage({ data: loadSuppressions(request(), response()) }).toHtml());

      equal(managed.includes("Add address"), true);
      equal(managed.includes("Bounce"), true);
    });

    test("the unsubscribe page's load of a GET shows the address and the topic and changes nothing", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: "newsletter" });
      const res = response();
      const data = loadUnsubscribe(request({ token }), res);

      equal(data.valid, true);
      equal(data.address, "ada@example.com");
      equal(data.topic, "newsletter");
      equal(data.topicName, "the newsletter");
      equal(data.brandName, "Example Co");
      equal(data.subscribed, true);
      equal(data.done, false);
      equal(res.statusCode, 200);
      equal(isSubscribed("ada@example.com", "newsletter"), true);

      const page = words(new UnsubscribePage({ data }).toHtml());

      equal(page.includes("ada@example.com"), true);
      equal(page.includes("Unsubscribe from the newsletter"), true);
      equal(page.includes("Unsubscribe from all marketing emails"), true);
    });

    test("the unsubscribe page's load of a POST unsubscribes the address from the link's topic", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: "newsletter" });
      const data = loadUnsubscribe(request({ token, method: "POST" }), response());

      equal(data.done, true);
      equal(data.subscribed, false);
      equal(isSubscribed("ada@example.com", "newsletter"), false);
      equal(isSubscribed("ada@example.com", "product-updates"), true);

      const page = words(new UnsubscribePage({ data }).toHtml());

      equal(page.includes("You are unsubscribed"), true);
      equal(page.includes("Subscribe again"), true);
    });

    test("a link to all marketing mail names marketing emails and offers one button", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: null });
      const data = loadUnsubscribe(request({ token }), response());
      const page = words(new UnsubscribePage({ data }).toHtml());

      equal(data.topic, null);
      equal(data.topicName, "marketing emails");
      equal(page.includes("Unsubscribe from marketing emails"), true);
      equal(page.includes("Unsubscribe from all marketing emails"), false);
    });

    test("a topic the app gave no name is shown by its key", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: "product-updates" });

      equal(loadUnsubscribe(request({ token }), response()).topicName, "product-updates");
    });

    test("the unsubscribe page's load of a changed token sets 404, changes nothing and says the link does not work", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: "newsletter" });
      const res = response();
      const data = loadUnsubscribe(request({ token: `${token}x`, method: "POST" }), res);

      equal(data.valid, false);
      equal(data.address, "");
      equal(res.statusCode, 404);
      equal(isSubscribed("ada@example.com", "newsletter"), true);
      equal(words(new UnsubscribePage({ data }).toHtml()).includes("This link does not work"), true);
    });

    test("the unsubscribe page needs no authorize hook", () => {
      configure({ ...OPTIONS });

      const token = signToken({ address: "ada@example.com", topic: null });

      equal(loadUnsubscribe(request({ token }), response()).valid, true);
    });
  });

  test("access", () => {
    test("with no authorize hook, the staff pages and their functions refuse", async () => {
      configure({ ...OPTIONS });

      const { suppression } = suppress("ada@example.com");

      equal(await refused(() => loadMessages(request(), response())), true);
      equal(await refused(() => loadSuppressions(request(), response())), true);
      equal(await refused(() => removeSuppression(suppression.id)), true);
      equal(await refused(() => addSuppression("bob@example.com")), true);
      equal(isSuppressed("ada@example.com"), true);
      equal(isSuppressed("bob@example.com"), false);
    });

    test("a hook that refuses EmailAction.ReadLog refuses both pages' load and allows managing suppressions", async () => {
      setUp({}, { authorize: refuse(EmailAction.ReadLog) });

      equal(await refused(() => loadMessages(request(), response())), true);
      equal(await refused(() => loadSuppressions(request(), response())), true);
      equal(await refused(() => addSuppression("bob@example.com")), false);
      equal(await refused(() => authorize(EmailAction.ManageSuppressions)), false);
    });

    test("a hook that refuses EmailAction.ManageSuppressions refuses adding and removing and allows the pages", async () => {
      setUp({}, { authorize: refuse(EmailAction.ManageSuppressions) });

      const { suppression } = suppress("ada@example.com");

      equal(await refused(() => removeSuppression(suppression.id)), true);
      equal(await refused(() => addSuppression("bob@example.com")), true);
      equal(await refused(() => loadMessages(request(), response())), false);
      equal(await refused(() => loadSuppressions(request(), response())), false);
      equal(isSuppressed("ada@example.com"), true);
    });

    test("with the hook allowing, the rpc functions add an address by hand and remove one", async () => {
      setUp();

      const added = addSuppression("Bob@Example.com");

      equal(added.address, "bob@example.com");
      equal(added.reason, SuppressionReason.Manual);
      equal(await errorOf(() => addSuppression("not an address")) instanceof ValidationError, true);
      equal(removeSuppression(added.id).id, added.id);
      equal(isSuppressed("bob@example.com"), false);
    });
  });
});
