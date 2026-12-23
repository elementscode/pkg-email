import { getAppUrl } from "@elements/app";
import { createHmac, timingSafeEqual } from "#crypto";
import { emailOptions } from "./configure";
import { UnsubscribeScope, normalizeAddress } from "./models";

/**
 * The app passed no signing secret to `configure`, so an unsubscribe link
 * can be neither made nor read.
 */
export class NoSigningSecretError extends Error {
  constructor() {
    super("@elements/email: no signing secret is set. Pass signingSecret to email.configure().");
    this.name = "NoSigningSecretError";
  }
}

function secret(): string {
  const value = emailOptions().signingSecret;

  if (!value) {
    throw new NoSigningSecretError();
  }

  return value;
}

function signature(payload: string): Buffer {
  return createHmac("sha256", secret()).update(payload).digest();
}

/**
 * The token of an unsubscribe link: the address and the topic as base64url
 * JSON, a dot, and the HMAC-SHA256 of that text with the signing secret. It
 * has no end date, because a person may open an old message.
 *
 * @server
 */
export function signToken(scope: UnsubscribeScope): string {
  const json = JSON.stringify({
    a: normalizeAddress(scope.address),
    t: scope.topic,
  });

  const payload = Buffer.from(json, "utf8").toString("base64url");

  return `${payload}.${signature(payload).toString("base64url")}`;
}

/**
 * The address and the topic a token names, or null for a token the signing
 * secret did not sign, or one that was changed after it was signed.
 *
 * @server
 */
export function readToken(token: string | undefined | null): UnsubscribeScope | null {
  if (!token) {
    return null;
  }

  const at = token.indexOf(".");

  if (at <= 0) {
    return null;
  }

  const payload = token.slice(0, at);
  const given = Buffer.from(token.slice(at + 1), "base64url");
  const expected = signature(payload);

  // timingSafeEqual takes the same time whatever the bytes are, so the time
  // an answer takes says nothing about how much of a guess was right.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }

  try {
    const scope = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { a?: unknown; t?: unknown };

    if (typeof scope.a !== "string" || scope.a === "") {
      return null;
    }

    return {
      address: scope.a,
      topic: typeof scope.t === "string" && scope.t !== "" ? scope.t : null,
    };
  } catch {
    return null;
  }
}

/**
 * The address of the unsubscribe page for an address and a topic. A null
 * topic is all marketing mail. A mail program posts to the same address to
 * unsubscribe in one click. The link starts with the `baseUrl` option, or
 * with the app's own URL when none was passed. The path of the page is the
 * `unsubscribePath` option, or `path` followed by "/unsubscribe".
 *
 * @server
 */
export function unsubscribeUrl(scope: UnsubscribeScope): string {
  const { baseUrl, path, unsubscribePath } = emailOptions();

  return `${baseUrl ?? getAppUrl()}${unsubscribePath ?? `${path}/unsubscribe`}/${signToken(scope)}`;
}
