import { ValidationError } from "@elements/app";
import { emailOptions } from "./configure";
import { hasControlCharacter } from "./address";
import { LayoutData, MessageKind, OutgoingMessage, normalizeAddress } from "./models";

/** The name of the Amazon SES message tag that holds the id of a message's row. */
export const MESSAGE_TAG = "emailMessageId";

/* The most characters an unsubscribe link has. */
const LINK_MAX_LENGTH = 2000;

/** What `send` passes to Elements' `email()` for one message. */
export interface Mail {
  to: string;
  from: string | undefined;
  replyTo: string | undefined;
  subject: string;
  body: OutgoingMessage["body"];
  headers: Record<string, string>;
}

/* The From header: the name and the address, or the address alone, or
   undefined to use `email.from` of the app's config. */
function fromHeader(): string | undefined {
  const { fromAddress, fromName } = emailOptions();

  if (!fromAddress) {
    return undefined;
  }

  if (!fromName) {
    return fromAddress;
  }

  // The name is written between quotes with no quote, backslash, angle
  // bracket, at sign or control character, so the header has one name and
  // one address, and the name holds no address of its own.
  return `"${fromName.replace(/["\\<>@\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "")}" <${fromAddress}>`;
}

/**
 * The unsubscribe link of a message: the `unsubscribeUrl` the app gave a
 * marketing message, or null for a transactional message, which has none.
 * The package builds no link, because only the app knows its own URL and
 * where it routes the unsubscribe page. A marketing message with no link,
 * or with one that is not a whole http or https address, throws.
 *
 * @server
 */
export function linkFor(message: Pick<OutgoingMessage, "kind" | "unsubscribeUrl">): string | null {
  if (message.kind !== MessageKind.Marketing) {
    return null;
  }

  const link = (message.unsubscribeUrl ?? "").trim();

  // The link is written between angle brackets in the List-Unsubscribe
  // header, whose entries a comma separates, so it has none of the three.
  if (link.length > LINK_MAX_LENGTH || !/^https?:\/\/[^\s<>,]+$/.test(link) || hasControlCharacter(link)) {
    throw new ValidationError(
      "@elements/email: a marketing message needs an unsubscribeUrl, the whole address of the app's unsubscribe page with the token of signToken().",
    );
  }

  return link;
}

/**
 * What the layout template shows: the brand, the logo, the accent color
 * and the postal address from the options, and the unsubscribe link the
 * app passes. The app passes the result to its email template, which
 * passes it to `<Layout data={...}>`. `unsubscribeUrl` is the same link the
 * app gives `send` for a marketing message. With none, as for a
 * transactional message, the layout has no unsubscribe link.
 *
 *   new NewsEmail({ layout: email.layoutData(unsubscribeUrl), issue })
 *
 * @server
 */
export function layoutData(unsubscribeUrl: string | null = null): LayoutData {
  const options = emailOptions();

  return {
    brandName: options.brandName,
    logoUrl: options.logoUrl,
    logoWidth: options.logoWidth,
    accentColor: options.accentColor,
    postalAddress: options.postalAddress,
    unsubscribeUrl,
  };
}

/**
 * The headers a message is sent with. Every message names its row in the
 * `X-SES-MESSAGE-TAGS` header, which Amazon SES returns with each delivery,
 * bounce and complaint, and its configuration set when one is configured.
 * A marketing message has the `List-Unsubscribe` and
 * `List-Unsubscribe-Post` headers of RFC 8058 with `link`, the unsubscribe
 * link the app gave, so a mail program shows its own unsubscribe button and
 * posts to the link when it is pressed.
 *
 * @server
 */
export function headersFor(messageId: string, link: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "X-SES-MESSAGE-TAGS": `${MESSAGE_TAG}=${messageId}`,
  };

  const set = emailOptions().configurationSet;

  if (set) {
    headers["X-SES-CONFIGURATION-SET"] = set;
  }

  if (link) {
    headers["List-Unsubscribe"] = `<${link}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  return headers;
}

/**
 * One message as Elements' `email()` takes it: the address, the from and
 * reply-to of the options, the subject, the app's body and the headers.
 * messageId is the id of the message's row in email.messages.
 *
 * @server
 */
export function mailFor(messageId: string, message: OutgoingMessage): Mail {
  return {
    to: normalizeAddress(message.to),
    from: fromHeader(),
    replyTo: emailOptions().replyTo ?? undefined,
    subject: message.subject.trim(),
    body: message.body,
    headers: headersFor(messageId, linkFor(message)),
  };
}
