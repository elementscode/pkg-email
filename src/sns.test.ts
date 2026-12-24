import { test, equal } from "@elements/app";
import { createSign, generateKeyPairSync } from "#crypto";
import { configure } from "./configure";
import { NOTIFICATION_MAX_BYTES, WebhookOutcome, receiveNotification } from "./events";
import { MessageKind } from "./models";
import { MESSAGE_TAG } from "./outgoing";
import { findSuppression, isSuppressed, send, unsuppress } from "./services";
import {
  SnsMessage,
  certificatePathOf,
  certificatesKept,
  confirmSubscription,
  forgetCertificates,
  isSnsUrl,
  regionOfTopic,
  snsTypeOf,
  stringToSign,
  verifySnsMessage,
} from "./sns";

/* A key pair made here stands in for Amazon's. Its public key is what the
   fake fetch answers with at the certificate's address. Every value is
   invented, and nothing is fetched from the network. */
const AMAZON = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SOMEONE_ELSE = generateKeyPairSync("rsa", { modulusLength: 2048 });

const PEM = AMAZON.publicKey.export({ type: "spki", format: "pem" }) as string;

const TOPIC = "arn:aws:sns:us-east-1:123456789012:mail-events";
const CERT_URL = "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem";

function sign(message: SnsMessage, key = AMAZON.privateKey): SnsMessage {
  const algorithm = message.SignatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256";

  return {
    ...message,
    Signature: createSign(algorithm).update(stringToSign(message), "utf8").sign(key, "base64"),
  };
}

function notification(fields: Partial<SnsMessage> = {}): SnsMessage {
  return {
    Type: "Notification",
    MessageId: "11111111-2222-3333-4444-555555555555",
    TopicArn: TOPIC,
    Message: "{\"eventType\":\"Send\"}",
    Timestamp: "2026-12-23T10:00:00.000Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: CERT_URL,
    ...fields,
  };
}

function confirmation(fields: Partial<SnsMessage> = {}): SnsMessage {
  return {
    Type: "SubscriptionConfirmation",
    MessageId: "66666666-7777-8888-9999-000000000000",
    TopicArn: TOPIC,
    Message: "You have chosen to subscribe to the topic.",
    Timestamp: "2026-12-23T10:00:00.000Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: CERT_URL,
    Token: "token-1",
    SubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=token-1",
    ...fields,
  };
}

/* Sets the topic and a fetch that answers with the local public key, and
   returns the list of every address that was fetched. */
function setUp(topic: string | null = TOPIC): string[] {
  const fetched: string[] = [];

  forgetCertificates();

  configure({ snsTopicArn: topic, signingSecret: "secret-one" }, {
    fetch: async (url) => {
      fetched.push(url);

      return PEM;
    },
  });

  return fetched;
}

/* The tests are nested in one block so they run one after another: they
   share what configure() sets. */
test("sns", () => {
  test("the text Amazon signs for a notification is each signed field's name and value on its own line", () => {
    equal(
      stringToSign(notification({ Message: "hello" })),
      "Message\nhello\n"
        + "MessageId\n11111111-2222-3333-4444-555555555555\n"
        + "Timestamp\n2026-12-23T10:00:00.000Z\n"
        + `TopicArn\n${TOPIC}\n`
        + "Type\nNotification\n",
    );
  });

  test("a notification's subject is signed when it has one, between the message id and the timestamp", () => {
    const text = stringToSign(notification({ Message: "hello", Subject: "News" }));

    equal(text.includes("MessageId\n11111111-2222-3333-4444-555555555555\nSubject\nNews\nTimestamp\n"), true);
  });

  test("the text signed for a subscription confirmation has the SubscribeURL and the Token and no Subject", () => {
    equal(
      stringToSign(confirmation({ Subject: "ignored" })),
      "Message\nYou have chosen to subscribe to the topic.\n"
        + "MessageId\n66666666-7777-8888-9999-000000000000\n"
        + "SubscribeURL\nhttps://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=token-1\n"
        + "Timestamp\n2026-12-23T10:00:00.000Z\n"
        + "Token\ntoken-1\n"
        + `TopicArn\n${TOPIC}\n`
        + "Type\nSubscriptionConfirmation\n",
    );
  });

  test("regionOfTopic reads the region of an SNS topic's ARN and nothing else", () => {
    equal(regionOfTopic(TOPIC), "us-east-1");
    equal(regionOfTopic("arn:aws:sns:eu-west-2:123456789012:mail"), "eu-west-2");
    equal(regionOfTopic("arn:aws:sqs:us-east-1:123456789012:mail"), null);
    equal(regionOfTopic("us-east-1"), null);
    equal(regionOfTopic(""), null);
    equal(regionOfTopic(null), null);
  });

  test("isSnsUrl takes only an https address whose host is sns.<region>.amazonaws.com", () => {
    equal(isSnsUrl(CERT_URL, "us-east-1"), true);
    equal(isSnsUrl(CERT_URL, "eu-west-1"), false);
    equal(isSnsUrl("http://sns.us-east-1.amazonaws.com/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("https://sns.us-east-1.amazonaws.com.example.com/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("https://example.com/sns.us-east-1.amazonaws.com/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("https://evil.sns.us-east-1.amazonaws.com/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("https://sns.us-east-1.amazonaws.com:8443/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("https://user@sns.us-east-1.amazonaws.com/cert.pem", "us-east-1"), false);
    equal(isSnsUrl("not a url", "us-east-1"), false);
    equal(isSnsUrl(undefined, "us-east-1"), false);
  });

  test("snsTypeOf knows the three types Amazon SNS sends", () => {
    equal(snsTypeOf("Notification"), "Notification");
    equal(snsTypeOf("SubscriptionConfirmation"), "SubscriptionConfirmation");
    equal(snsTypeOf("UnsubscribeConfirmation"), "UnsubscribeConfirmation");
    equal(snsTypeOf("Other"), null);
    equal(snsTypeOf(undefined), null);
  });

  test("a notification signed with SHA256 by the certificate's key passes, and the certificate is fetched once", async () => {
    const fetched = setUp();

    equal(await verifySnsMessage(sign(notification())), true);
    equal(await verifySnsMessage(sign(notification({ Message: "second" }))), true);
    equal(fetched, [CERT_URL]);
  });

  test("a notification signed with SHA1 and SignatureVersion 1 passes", async () => {
    setUp();

    equal(await verifySnsMessage(sign(notification({ SignatureVersion: "1" }))), true);
  });

  test("a signed subscription confirmation passes", async () => {
    setUp();

    equal(await verifySnsMessage(sign(confirmation())), true);
  });

  test("a message changed after it was signed is refused", async () => {
    setUp();

    const signed = sign(notification());

    equal(await verifySnsMessage({ ...signed, Message: "{\"eventType\":\"Bounce\"}" }), false);
    equal(await verifySnsMessage({ ...signed, Timestamp: "2026-12-24T10:00:00.000Z" }), false);
  });

  test("a message signed by another key is refused", async () => {
    setUp();

    equal(await verifySnsMessage(sign(notification(), SOMEONE_ELSE.privateKey)), false);
  });

  test("a message with no signature, or one that is not base64 of a signature, is refused", async () => {
    const fetched = setUp();

    equal(await verifySnsMessage(notification()), false);
    equal(fetched.length, 0);
    equal(await verifySnsMessage(notification({ Signature: "not a signature" })), false);
  });

  test("a certificate at another host is refused and is not fetched", async () => {
    const fetched = setUp();

    const elsewhere = sign(notification({ SigningCertURL: "https://sns.us-east-1.amazonaws.com.example.com/cert.pem" }));
    const otherRegion = sign(notification({ SigningCertURL: "https://sns.eu-west-1.amazonaws.com/cert.pem" }));
    const plain = sign(notification({ SigningCertURL: "http://sns.us-east-1.amazonaws.com/cert.pem" }));

    equal(await verifySnsMessage(elsewhere), false);
    equal(await verifySnsMessage(otherRegion), false);
    equal(await verifySnsMessage(plain), false);
    equal(fetched.length, 0);
  });

  test("a certificate address with a query, a fragment or another path is refused and nothing is fetched", async () => {
    const fetched = setUp();

    const addresses = [
      `${CERT_URL}?n=1`,
      `${CERT_URL}?`,
      `${CERT_URL}#n=1`,
      "https://sns.us-east-1.amazonaws.com/cert.pem",
      "https://sns.us-east-1.amazonaws.com/",
      "https://sns.us-east-1.amazonaws.com/?Action=GetTopicAttributes&TopicArn=arn%3Aaws%3Asns%3Aus-east-1%3A1%3Ax&X-Amz-Signature=0",
      "https://sns.us-east-1.amazonaws.com/x/SimpleNotificationService-0123456789abcdef.pem",
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem/x",
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789ABCDEF.pem",
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-.pem",
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem%3Fn=1",
      "https://sns.us-east-1.amazonaws.com/%2e%2e/SimpleNotificationService-0123456789abcdef.pem",
      `https://sns.us-east-1.amazonaws.com/SimpleNotificationService-${"a".repeat(200000)}.pem`,
    ];

    for (const address of addresses) {
      equal([address.slice(0, 120), certificatePathOf(address, "us-east-1")], [address.slice(0, 120), null]);
      equal(await verifySnsMessage(sign(notification({ SigningCertURL: address }))), false);
    }

    // A counter in the query string is one address each time, and none is fetched.
    for (let counter = 0; counter < 50; counter++) {
      equal(await verifySnsMessage(notification({ SigningCertURL: `${CERT_URL}?n=${counter}`, Signature: "AAAA" })), false);
    }

    equal(fetched, []);
    equal(certificatesKept(), 0);
    equal(certificatePathOf(CERT_URL, "us-east-1"), "/SimpleNotificationService-0123456789abcdef.pem");
  });

  test("a message forged with an attacker's key and certificate address is refused, and suppresses nothing", async () => {
    const fetched = setUp();
    const victim = `victim.${crypto.randomUUID().slice(0, 8)}@snstest.example`;

    const bounce = JSON.stringify({
      eventType: "Bounce",
      mail: { messageId: "forged-0001", destination: [victim] },
      bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: victim }] },
    });

    const addresses = [
      "https://attacker.example/SimpleNotificationService-0123456789abcdef.pem",
      "https://sns.us-east-1.amazonaws.com/?Action=GetTopicAttributes&TopicArn=arn%3Aaws%3Asns%3Aus-east-1%3A999999999999%3Akey",
      `${CERT_URL}?key=attacker`,
      CERT_URL,
    ];

    for (const address of addresses) {
      const forged = sign(notification({ Message: bounce, SigningCertURL: address }), SOMEONE_ELSE.privateKey);

      equal(await receiveNotification(JSON.stringify(forged)), WebhookOutcome.Refused);
    }

    equal(isSuppressed(victim), false);
    equal(fetched, [CERT_URL], "only the certificate's own address was fetched, for the last message");
  });

  test("the newest four certificates are kept, and an address that answers with no certificate is not kept", async () => {
    const fetched: string[] = [];

    forgetCertificates();

    configure({ snsTopicArn: TOPIC, signingSecret: "secret-one" }, {
      fetch: async (url) => {
        fetched.push(url);

        if (url.endsWith("-dead.pem")) {
          throw new Error("404");
        }

        return url.endsWith("-beef.pem") ? "<html>not a certificate</html>" : PEM;
      },
    });

    const at = (hex: string): string => `https://sns.us-east-1.amazonaws.com/SimpleNotificationService-${hex}.pem`;

    for (const hex of ["a1", "a2", "a3", "a4", "a5", "a6"]) {
      equal(await verifySnsMessage(sign(notification({ SigningCertURL: at(hex) }))), true);
    }

    equal(certificatesKept(), 4);
    equal(await verifySnsMessage(sign(notification({ SigningCertURL: at("dead") }))), false);
    equal(await verifySnsMessage(sign(notification({ SigningCertURL: at("beef") }))), false);
    equal(certificatesKept(), 4);

    fetched.length = 0;

    equal(await verifySnsMessage(sign(notification({ SigningCertURL: at("a6") }))), true);
    equal(await verifySnsMessage(sign(notification({ SigningCertURL: at("a3") }))), true);
    equal(fetched, [], "a kept certificate is not fetched again");
    equal(await verifySnsMessage(sign(notification({ SigningCertURL: at("a1") }))), true);
    equal(fetched, [at("a1")], "the oldest was dropped");
  });

  test("a body over 1 MB is refused before it is parsed, and a signed body under it is handled", async () => {
    const fetched = setUp();
    const large = JSON.stringify(sign(notification({ Message: `{"eventType":"Send","pad":"${"x".repeat(NOTIFICATION_MAX_BYTES)}"}` })));
    const small = JSON.stringify(sign(notification()));

    equal(large.length > NOTIFICATION_MAX_BYTES, true);
    equal(await receiveNotification(large), WebhookOutcome.Refused);
    equal(await receiveNotification(Buffer.from(large, "utf8")), WebhookOutcome.Refused);
    equal(fetched, [], "nothing of the large body was read");
    equal(await receiveNotification(small), WebhookOutcome.Handled);
  });

  test("a signed bounce sent a second time does not put back an address a person took off the list", async () => {
    setUp();

    const known = `known.${crypto.randomUUID().slice(0, 8)}@snstest.example`;
    const unknown = `unknown.${crypto.randomUUID().slice(0, 8)}@snstest.example`;

    const sent = send({
      to: known,
      subject: "Your receipt",
      kind: MessageKind.Transactional,
      idempotencyKey: `sns:${crypto.randomUUID()}`,
      body: { toHtml: () => "<p>receipt</p>", toText: () => "receipt" },
    }).message;

    const bounceOf = (address: string, tags: Record<string, string[]>, id: string): string => {
      return JSON.stringify(sign(notification({
        MessageId: id,
        Message: JSON.stringify({
          eventType: "Bounce",
          mail: { messageId: `ses-${id}`, destination: [address], tags },
          bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: address }] },
        }),
      })));
    };

    // A bounce of a message of this database, and one of a message it does not hold.
    const first = bounceOf(known, { [MESSAGE_TAG]: [sent.id] }, crypto.randomUUID());
    const second = bounceOf(unknown, {}, crypto.randomUUID());

    for (const [body, address] of [[first, known], [second, unknown]]) {
      equal(await receiveNotification(body), WebhookOutcome.Handled);
      equal(isSuppressed(address), true);

      unsuppress(findSuppression(address)!.id);

      equal(await receiveNotification(body), WebhookOutcome.Handled);
      equal([address, isSuppressed(address)], [address, false]);
    }

    // Another bounce of the unknown message's address, in a new notification, suppresses.
    equal(await receiveNotification(bounceOf(unknown, {}, crypto.randomUUID())), WebhookOutcome.Handled);
    equal(isSuppressed(unknown), true);
  });

  test("a type Amazon SNS does not send is refused", async () => {
    const fetched = setUp();

    equal(await verifySnsMessage(sign(notification({ Type: "Something" }))), false);
    equal(fetched.length, 0);
  });

  test("a message from another topic is refused, though Amazon signed it", async () => {
    const fetched = setUp();

    const other = sign(notification({ TopicArn: "arn:aws:sns:us-east-1:999999999999:someone-elses" }));

    equal(await verifySnsMessage(other), false);
    equal(fetched.length, 0);
  });

  test("an unknown signature version is refused", async () => {
    setUp();

    equal(await verifySnsMessage(sign(notification({ SignatureVersion: "3" }))), false);
  });

  test("with no topic configured, every message is refused", async () => {
    const fetched = setUp(null);

    equal(await verifySnsMessage(sign(notification())), false);
    equal(fetched.length, 0);
  });

  test("an empty topic, and one of only spaces, refuse every message, also one that names that topic", async () => {
    for (const topic of ["", "   "]) {
      const fetched = setUp(topic);

      equal(await verifySnsMessage(sign(notification())), false);
      equal(await verifySnsMessage(sign(notification({ TopicArn: topic }))), false);
      equal(await receiveNotification(JSON.stringify(sign(notification({ TopicArn: topic })))), WebhookOutcome.Refused);
      equal(fetched.length, 0);
    }

    setUp();

    equal(await receiveNotification(JSON.stringify(sign(notification({ Type: "UnsubscribeConfirmation" })))), WebhookOutcome.Ignored);
  });

  test("confirmSubscription fetches a SubscribeURL at Amazon SNS in the topic's region", async () => {
    const fetched = setUp();

    equal(await confirmSubscription(confirmation()), true);
    equal(fetched, ["https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=token-1"]);
  });

  test("confirmSubscription does not fetch a SubscribeURL at another host", async () => {
    const fetched = setUp();

    equal(await confirmSubscription(confirmation({ SubscribeURL: "https://example.com/confirm" })), false);
    equal(await confirmSubscription(confirmation({ SubscribeURL: undefined })), false);
    equal(fetched.length, 0);
  });
});
