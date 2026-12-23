import { Email, EmailBody } from "@elements/app";
import { emailOptions } from "./configure";
import Layout from "./emails/layout";
import { MessageKind, OutgoingMessage, normalizeAddress } from "./models";
import { unsubscribeUrl } from "./token";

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

/* The footer of the plain text part: the brand, the postal address and the
   unsubscribe link, under the line "-- " that mail programs read as the
   start of a signature. */
function textFooter(link: string | null): string {
  const { brandName, postalAddress } = emailOptions();
  const lines: string[] = [];

  if (brandName !== "") {
    lines.push(brandName);
  }

  if (postalAddress) {
    lines.push(postalAddress);
  }

  if (link) {
    lines.push(`Unsubscribe: ${link}`);
  }

  if (lines.length === 0) {
    return "";
  }

  return `\n\n-- \n${lines.join("\n")}`;
}

/** An instance of the layout template. */
export type LayoutTemplate = InstanceType<typeof Layout>;

/** The fields of a message that `preview` reads. */
export type PreviewMessage = Pick<OutgoingMessage, "to" | "subject" | "html" | "kind" | "topic">;

/* The layout template around a message's content. */
function layoutOf(subject: string, html: string, link: string | null): LayoutTemplate {
  const options = emailOptions();

  return new Layout({
    subject,
    content: html,
    brandName: options.brandName,
    logoUrl: options.logoUrl,
    logoWidth: options.logoWidth,
    accentColor: options.accentColor,
    postalAddress: options.postalAddress,
    unsubscribeUrl: link,
  });
}

/**
 * A message inside the app's layout, as a template a route can return to
 * show the message in a browser before any is sent. Nothing is recorded.
 *
 *   app.route("/dev/emails/reset", () => email.preview(resetMessage(sampleUser)));
 *
 * @server
 */
export function preview(message: PreviewMessage): LayoutTemplate {
  return layoutOf(message.subject, message.html, linkFor(message));
}

/**
 * The body of a message inside the app's one layout, as the `body` of
 * Elements' `email()`. The HTML is the layout template with the content in
 * it. The text is the content's text with the footer under it.
 *
 * @server
 */
export function layoutBody(
  subject: string,
  html: string,
  text: string,
  link: string | null = null,
): EmailBody {
  // Elements passes the render context of an email, which makes
  // root-relative addresses absolute. A template's toHtml takes it, as
  // EmailBody declares.
  const template: EmailBody = layoutOf(subject, html, link);

  return {
    toHtml: (ctx) => template.toHtml(ctx),
    toText: () => `${text.trim()}${textFooter(link)}\n`,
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

/** The name of the Amazon SES message tag that holds the id of a message's row. */
export const MESSAGE_TAG = "emailMessageId";

/**
 * The unsubscribe link of a message, or null for a transactional message,
 * which has none.
 *
 * @server
 */
export function linkFor(message: Pick<OutgoingMessage, "to" | "kind" | "topic">): string | null {
  if (message.kind !== MessageKind.Marketing) {
    return null;
  }

  return unsubscribeUrl({
    address: normalizeAddress(message.to),
    topic: message.topic ?? null,
  });
}

/**
 * One message laid out and ready to send, as an Elements `Email`: the
 * layout around the content, the footer under the text, and the headers.
 * Its `html` and `text` are rendered here, and nothing is sent until its
 * `send()` is called.
 *
 * @server
 */
export function renderEmail(messageId: string, message: OutgoingMessage): Email {
  const options = emailOptions();
  const link = linkFor(message);

  return new Email({
    to: normalizeAddress(message.to),
    from: fromHeader(),
    replyTo: options.replyTo ?? undefined,
    subject: message.subject,
    body: layoutBody(message.subject, message.html, message.text, link),
    headers: headersFor(messageId, link),
  });
}
