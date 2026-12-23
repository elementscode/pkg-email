import { emailOptions } from "./configure";
import { LayoutData, LinkScope, MessageKind, OutgoingMessage, normalizeAddress } from "./models";
import { unsubscribeUrl } from "./token";

/** The name of the Amazon SES message tag that holds the id of a message's row. */
export const MESSAGE_TAG = "emailMessageId";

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

  return `"${fromName.replace(/["\\\r\n]/g, "")}" <${fromAddress}>`;
}

/**
 * The unsubscribe link of a message, or null for a transactional message,
 * which has none.
 *
 * @server
 */
export function linkFor(message: LinkScope): string | null {
  if (message.kind !== MessageKind.Marketing) {
    return null;
  }

  return unsubscribeUrl({
    address: normalizeAddress(message.to),
    topic: message.topic ?? null,
  });
}

/**
 * What the layout template shows: the brand, the logo, the accent color
 * and the postal address from the options, and the unsubscribe link of the
 * message. The app passes it to its email template, which passes it to
 * `<Layout data={...}>`. With no message, or a transactional one, the
 * layout has no unsubscribe link.
 *
 *   new NewsEmail({ layout: email.layoutData({ to, kind: "marketing", topic: "newsletter" }), issue })
 *
 * @server
 */
export function layoutData(message?: LinkScope): LayoutData {
  const options = emailOptions();

  return {
    brandName: options.brandName,
    logoUrl: options.logoUrl,
    logoWidth: options.logoWidth,
    accentColor: options.accentColor,
    postalAddress: options.postalAddress,
    unsubscribeUrl: message ? linkFor(message) : null,
  };
}

/**
 * The headers a message is sent with. Every message names its row in the
 * `X-SES-MESSAGE-TAGS` header, which Amazon SES returns with each delivery,
 * bounce and complaint, and its configuration set when one is configured.
 * A marketing message has the `List-Unsubscribe` and
 * `List-Unsubscribe-Post` headers of RFC 8058, so a mail program shows its
 * own unsubscribe button and posts to the link when it is pressed.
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
