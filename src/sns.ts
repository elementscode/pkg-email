import { createVerify } from "#crypto";
import { emailHooks, emailOptions } from "./configure";

/** A message as Amazon SNS posts it to an HTTPS endpoint. */
export interface SnsMessage {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

/** The types of message Amazon SNS posts. */
export enum SnsType {
  Notification = "Notification",
  SubscriptionConfirmation = "SubscriptionConfirmation",
  UnsubscribeConfirmation = "UnsubscribeConfirmation",
}

/* The fields Amazon signs, in the order it signs them. A notification's
   Subject is signed only when the message has one. */
const NOTIFICATION_FIELDS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"] as const;

const CONFIRMATION_FIELDS = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"] as const;

/**
 * The SNS type of a message, or null for a type Amazon SNS does not send.
 *
 * @server
 */
export function snsTypeOf(word: unknown): SnsType | null {
  switch (word) {
    case SnsType.Notification:
      return SnsType.Notification;

    case SnsType.SubscriptionConfirmation:
      return SnsType.SubscriptionConfirmation;

    case SnsType.UnsubscribeConfirmation:
      return SnsType.UnsubscribeConfirmation;
  }

  return null;
}

/**
 * The text Amazon SNS signs for a message: each signed field's name and
 * value, each on its own line.
 *
 * @server
 */
export function stringToSign(message: SnsMessage): string {
  const fields = message.Type === SnsType.Notification ? NOTIFICATION_FIELDS : CONFIRMATION_FIELDS;
  let text = "";

  for (const name of fields) {
    const value = message[name];

    if (value === undefined || value === null) {
      continue;
    }

    text += `${name}\n${value}\n`;
  }

  return text;
}

/**
 * The region in a topic's ARN, such as "us-east-1" in
 * "arn:aws:sns:us-east-1:123456789012:mail", or null for text that is not
 * an SNS topic's ARN.
 *
 * @server
 */
export function regionOfTopic(arn: string | null): string | null {
  const match = /^arn:aws[a-z-]*:sns:([a-z0-9-]+):\d{12}:[A-Za-z0-9_.-]+$/.exec(arn ?? "");

  return match ? match[1] : null;
}

/**
 * Whether a URL is an https address at Amazon SNS in the region: the host
 * is exactly `sns.<region>.amazonaws.com`, with no port, user or password.
 * The signing certificate and the address that confirms a subscription are
 * fetched only from such a URL.
 *
 * @server
 */
export function isSnsUrl(url: string | undefined, region: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(url ?? "");
  } catch {
    return false;
  }

  return parsed.protocol === "https:"
    && parsed.host === `sns.${region}.amazonaws.com`
    && parsed.username === ""
    && parsed.password === "";
}

/* The path of a signing certificate at Amazon SNS, such as
   "/SimpleNotificationService-0123456789abcdef.pem". */
const CERTIFICATE_PATH = /^\/SimpleNotificationService-[0-9a-f]{1,64}\.pem$/;

/* The most characters a SigningCertURL or a SubscribeURL has. */
const URL_MAX_LENGTH = 2000;

/**
 * The path of a signing certificate's URL, or null for a URL the
 * certificate is not fetched from. The URL is an https address at
 * `sns.<region>.amazonaws.com` whose path is
 * `/SimpleNotificationService-<hex digits>.pem`, with no query, no fragment,
 * no port, no user and no password. An address of the Amazon SNS API, which
 * has a query, is not a certificate's.
 *
 * @server
 */
export function certificatePathOf(url: string | undefined, region: string): string | null {
  if (typeof url !== "string" || url.length > URL_MAX_LENGTH || url.includes("?") || url.includes("#")) {
    return null;
  }

  if (!isSnsUrl(url, region)) {
    return null;
  }

  const parsed = new URL(url);

  if (parsed.port !== "" || parsed.search !== "" || parsed.hash !== "" || !CERTIFICATE_PATH.test(parsed.pathname)) {
    return null;
  }

  // The URL is exactly the host and the path, as written: no escape and no
  // dot segment that a parser reads as another path.
  return url === `https://sns.${region}.amazonaws.com${parsed.pathname}` ? parsed.pathname : null;
}

/* How many signing certificates are kept. Amazon signs with one
   certificate for a region and changes it rarely, so the newest few are the
   ones in use, and the oldest is dropped when another is fetched. */
const CERTIFICATES_KEPT = 4;

/* The most characters a certificate has, and how long a fetch may take. */
const CERTIFICATE_MAX_LENGTH = 16_000;

const FETCH_TIMEOUT_MS = 5000;

/* The certificates fetched, by the path of their URL, the oldest first. */
const certificates = new Map<string, string>();

async function fetchText(url: string): Promise<string> {
  const hook = emailHooks().fetch;

  if (hook) {
    return await hook(url);
  }

  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

  if (!response.ok) {
    throw new Error(`@elements/email: ${url} answered ${response.status}.`);
  }

  return await response.text();
}

/* The certificate at a path of Amazon SNS in a region, or null when the
   address does not answer with one. One that was fetched is kept. */
async function certificateAt(path: string, region: string): Promise<string | null> {
  const kept = certificates.get(path);

  if (kept !== undefined) {
    return kept;
  }

  let pem: string;

  try {
    pem = await fetchText(`https://sns.${region}.amazonaws.com${path}`);
  } catch {
    return null;
  }

  if (typeof pem !== "string" || pem.length > CERTIFICATE_MAX_LENGTH || !pem.trimStart().startsWith("-----BEGIN ")) {
    return null;
  }

  if (certificates.size >= CERTIFICATES_KEPT) {
    certificates.delete(certificates.keys().next().value as string);
  }

  certificates.set(path, pem);

  return pem;
}

/** How many signing certificates are kept now. A test reads it. */
export function certificatesKept(): number {
  return certificates.size;
}

/** Forgets every signing certificate that was fetched. A test calls it. */
export function forgetCertificates(): void {
  certificates.clear();
}

/**
 * Whether Amazon SNS sent a message to the topic the app configured. All of
 * these hold for a message that passes:
 *
 * - its type is one Amazon SNS sends,
 * - its TopicArn is the `snsTopicArn` option,
 * - its SigningCertURL is an https address at `sns.<region>.amazonaws.com`,
 *   for the region of that topic, whose path is
 *   `/SimpleNotificationService-<hex digits>.pem` and which has no query,
 * - its Signature is a signature of the signed fields by that certificate's
 *   key: SHA256 with RSA for SignatureVersion 2 and SHA1 with RSA for 1.
 *
 * A message with no signature, or with a certificate at any other address,
 * is refused before anything is fetched. A certificate is fetched once and
 * kept by its path, and the newest four are kept.
 *
 * @server
 */
export async function verifySnsMessage(message: SnsMessage): Promise<boolean> {
  const topic = emailOptions().snsTopicArn;
  const region = regionOfTopic(topic);

  if (!message || typeof message !== "object" || region === null) {
    return false;
  }

  if (snsTypeOf(message.Type) === null || message.TopicArn !== topic) {
    return false;
  }

  if (typeof message.Signature !== "string" || message.Signature === "") {
    return false;
  }

  // The certificate's address is checked before anything is fetched, as
  // Amazon documents: https, the host of Amazon SNS in the topic's region,
  // and the path of a certificate with no query.
  const path = certificatePathOf(message.SigningCertURL, region);

  if (path === null) {
    return false;
  }

  let algorithm: string;

  switch (message.SignatureVersion) {
    case "1":
      algorithm = "RSA-SHA1";
      break;

    case "2":
      algorithm = "RSA-SHA256";
      break;

    default:
      return false;
  }

  const pem = await certificateAt(path, region);

  if (pem === null) {
    return false;
  }

  try {
    return createVerify(algorithm).update(stringToSign(message), "utf8").verify(pem, message.Signature, "base64");
  } catch {
    return false;
  }
}

/**
 * Confirms a subscription of the app's webhook to the topic, by fetching
 * the SubscribeURL of a verified SubscriptionConfirmation message. A
 * SubscribeURL that is not at Amazon SNS in the topic's region is not
 * fetched, and false is returned.
 *
 * @server
 */
export async function confirmSubscription(message: SnsMessage): Promise<boolean> {
  const region = regionOfTopic(emailOptions().snsTopicArn);

  const url = message.SubscribeURL;

  if (region === null || typeof url !== "string" || url.length > URL_MAX_LENGTH || !isSnsUrl(url, region)) {
    return false;
  }

  await fetchText(message.SubscribeURL as string);

  return true;
}
