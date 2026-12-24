import { createHmac, timingSafeEqual } from "#crypto";
import { NoSigningSecretError, emailOptions } from "./configure";
import { UnsubscribeScope, normalizeAddress } from "./models";

/* The signing secret. `configure` refuses to run without one, so it is
   missing only in an app that has not called `configure`. */
function secret(): string {
  const value = emailOptions().signingSecret;

  if (!value) {
    throw new NoSigningSecretError();
  }

  return value;
}

/* The most characters a token has: an address of 254 characters and a topic
   as base64url JSON, with the signature, are under 1,000. */
const TOKEN_MAX_LENGTH = 2000;

/* What the token is for. It is signed with the payload, so a text signed
   with the same secret for any other purpose is not an unsubscribe token,
   and an unsubscribe token is good for nothing else. */
const PURPOSE = "@elements/email unsubscribe v1";

function signature(payload: string): Buffer {
  return createHmac("sha256", secret()).update(`${PURPOSE}\n${payload}`).digest();
}

/**
 * The token of an unsubscribe link: the address and the topic as base64url
 * JSON, a dot, and the HMAC-SHA256 of that text with the signing secret. It
 * has no end date, because a person may open an old message. A null topic
 * is all marketing mail. The app makes the link itself: `getAppUrl()`, the
 * path it routes the unsubscribe page at, a slash and this token, which the
 * page reads from the route's `:token` parameter. A token holds only
 * letters, digits, `-`, `_` and one dot, so it needs no encoding in a path.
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
  if (typeof token !== "string" || token === "" || token.length > TOKEN_MAX_LENGTH) {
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
