import { test, equal } from "@elements/app";
import { createSign, generateKeyPairSync } from "#crypto";
import { configure } from "./configure";
import { WebhookOutcome, receiveNotification } from "./events";
import {
  SnsMessage,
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
