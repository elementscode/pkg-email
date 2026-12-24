/* The enums and the rows of the email package. Browser code imports this
   file too, so nothing in it reads the database or a secret. */
import type { EmailBody } from "@elements/app";

/** What a person can do in the email pages. The app's authorize hook is given one. */
export enum EmailAction {
  /** Read the log of sent messages and the suppression list. */
  ReadLog,

  /** Add an address to the suppression list or take one off it. */
  ManageSuppressions,
}

/**
 * Why a message is sent. The values are the ones the check constraint
 * messagesKindCheck allows in email.messages.kind, and a test compares the
 * two lists.
 */
export enum MessageKind {
  /** An answer to something the person did, such as a password reset. */
  Transactional = "transactional",

  /** Everything else. It carries an unsubscribe link. */
  Marketing = "marketing",
}

/**
 * The states of a message. The values are the ones the check constraint
 * messagesStatusCheck allows in email.messages.status, and a test compares
 * the two lists.
 */
export enum MessageStatus {
  Queued = "queued",
  Sent = "sent",
  Delivered = "delivered",
  Bounced = "bounced",
  Complained = "complained",
  Failed = "failed",
  Suppressed = "suppressed",
  Unsubscribed = "unsubscribed",
}

/**
 * The kinds of bounce. Only a permanent bounce suppresses the address. The
 * values are the ones the check constraint messagesBounceKindCheck allows
 * in email.messages.bounceKind, and a test compares the two lists.
 */
export enum BounceKind {
  Permanent = "permanent",
  Transient = "transient",
  Undetermined = "undetermined",
}

/**
 * Why an address is on the suppression list. The values are the ones the
 * check constraint suppressionsReasonCheck allows in
 * email.suppressions.reason, and a test compares the two lists.
 */
export enum SuppressionReason {
  Bounce = "bounce",
  Complaint = "complaint",
  Manual = "manual",
}

/**
 * Whether an address takes marketing mail. The values are the ones the
 * check constraint subscriptionsStatusCheck allows in
 * email.subscriptions.status, and a test compares the two lists.
 */
export enum SubscriptionStatus {
  Subscribed = "subscribed",
  Unsubscribed = "unsubscribed",
}

/** What `send` did with a message. */
export enum SendOutcome {
  /** The message was given to Elements' `email()` and is recorded as sent. */
  Sent = "sent",

  /** A message with the same idempotency key was recorded before. Nothing was sent now. */
  Duplicate = "duplicate",

  /** The address is on the suppression list. Nothing was sent. */
  Suppressed = "suppressed",

  /** A marketing message to an address that has unsubscribed. Nothing was sent. */
  Unsubscribed = "unsubscribed",
}

/** The name of Amazon SES in a message's vendor column. */
export const VENDOR = "ses";

/** A message the app asks to send. */
export interface OutgoingMessage {
  /** One address. A message to several people is one send each. */
  to: string;
  subject: string;

  /**
   * The body of the message: an instance of one of the app's email
   * templates, such as `new ReceiptEmail({ ... })`. It is the `body` of
   * Elements' `email()`.
   */
  body: EmailBody;

  /** A MessageKind, or its label as a plain string: "transactional" or "marketing". */
  kind: MessageKind | `${MessageKind}`;

  /** A short key the sender defines, such as "newsletter". A person can unsubscribe from one topic. */
  topic?: string;

  /**
   * The unsubscribe link of a marketing message, which `send` refuses to
   * send without one: the whole address of the app's unsubscribe page for
   * this message's address and topic. The app builds it from `getAppUrl()`,
   * the path it routes the unsubscribe page at, and the token `signToken`
   * returns. `send` puts it in the List-Unsubscribe header, and the app
   * passes the same link to `layoutData` for the footer. A transactional
   * message has none.
   */
  unsubscribeUrl?: string;

  /** The id of the app's user the message is for. */
  userId?: string;

  /** The sender's key for this message. A second send with the same key sends nothing. */
  idempotencyKey: string;
}

/** A row of email.messages. */
export interface Message {
  id: string;
  createdAt: Date;
  address: string;
  userId: string | null;
  subject: string;
  kind: MessageKind;
  topic: string | null;
  idempotencyKey: string;
  status: MessageStatus;
  sentAt: Date | null;
  deliveredAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  failedAt: Date | null;
  suppressedAt: Date | null;
  unsubscribedAt: Date | null;
  bounceKind: BounceKind | null;
  error: string | null;
  vendor: string | null;
  vendorId: string | null;
}

/** What `send` returns: what was done, and the message's row. */
export interface SendResult {
  outcome: SendOutcome;
  message: Message;
}

/**
 * What the layout template shows around a message's content. `layoutData`
 * returns it from the options the app passed to `configure` and the
 * unsubscribe link the app passes it.
 */
export interface LayoutData {
  /** The name in the header and the footer. "" shows none. */
  brandName: string;

  /** The address of a logo image for the header. null shows the brand name as text. */
  logoUrl: string | null;

  /** The width of the logo in pixels. */
  logoWidth: number;

  /** The color of the header's rule: six hex digits after a #. */
  accentColor: string;

  /** The company's postal address, shown in the footer. */
  postalAddress: string | null;

  /** The unsubscribe link the app built for a marketing message, or null for a transactional message. */
  unsubscribeUrl: string | null;
}

/** A row of email.suppressions. */
export interface Suppression {
  id: string;
  address: string;
  reason: SuppressionReason;
  messageId: string | null;
  suppressedAt: Date;
}

/** A row of email.subscriptions. A null topic is all marketing mail. */
export interface Subscription {
  id: string;
  address: string;
  topic: string | null;
  status: SubscriptionStatus;
  changedAt: Date;
}

/** What an unsubscribe link names: an address, and a topic or null for all marketing mail. */
export interface UnsubscribeScope {
  address: string;
  topic: string | null;
}

/** What the onBounced hook is given. message is null for a bounce of a message this database does not hold. */
export interface BounceEvent {
  address: string;
  kind: BounceKind;
  message: Message | null;

  /** Whether the bounce put the address on the suppression list. */
  suppressed: boolean;
}

/** What the onComplained hook is given. */
export interface ComplaintEvent {
  address: string;
  message: Message | null;
}

/** A filter of the message log. */
export interface MessageFilter {
  /** Only messages in this state. */
  status?: MessageStatus;

  /** Only messages whose address contains this text. */
  address?: string;

  /** The page of results, from 1. */
  page?: number;
}

/** One page of the message log, newest first, with the count of all that match. */
export interface MessagePage {
  messages: Message[];
  total: number;
  page: number;
  pages: number;
}

/** A filter of the suppression list. */
export interface SuppressionFilter {
  /** Only addresses that contain this text. */
  address?: string;

  /** The page of results, from 1. */
  page?: number;
}

/** One page of the suppression list, the latest first, with the count of all that match. */
export interface SuppressionPage {
  suppressions: Suppression[];
  total: number;
  page: number;
  pages: number;
}

const STATUS_NAMES: Record<MessageStatus, string> = {
  [MessageStatus.Queued]: "Queued",
  [MessageStatus.Sent]: "Sent",
  [MessageStatus.Delivered]: "Delivered",
  [MessageStatus.Bounced]: "Bounced",
  [MessageStatus.Complained]: "Complained",
  [MessageStatus.Failed]: "Failed",
  [MessageStatus.Suppressed]: "Suppressed",
  [MessageStatus.Unsubscribed]: "Unsubscribed",
};

/** The name of a message's state, as the pages show it. */
export function statusName(status: MessageStatus): string {
  return STATUS_NAMES[status];
}

const REASON_NAMES: Record<SuppressionReason, string> = {
  [SuppressionReason.Bounce]: "Bounce",
  [SuppressionReason.Complaint]: "Complaint",
  [SuppressionReason.Manual]: "Added by hand",
};

/** The name of a suppression's reason, as the pages show it. */
export function reasonName(reason: SuppressionReason): string {
  return REASON_NAMES[reason];
}

/** The most characters an email address has. */
export const MAILBOX_MAX_LENGTH = 254;

/*
 * A character a mail program reads as more than one address, a name, a
 * comment or a new header line: whitespace, a control character, a comma,
 * a semicolon, a colon, angle and square brackets, parentheses, a double
 * quote and a backslash.
 */
const NOT_IN_A_MAILBOX = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029,;:<>()[\]"\\]/;

/**
 * Whether the text is exactly one email address: at most 254 characters,
 * one `@` with text on both sides, and no whitespace, control character,
 * comma, semicolon, colon, bracket, parenthesis, double quote or backslash.
 * `"a@x.test, b@y.test"` and an address followed by a new line are not.
 * The text is checked as given, so a caller trims it first.
 */
export function isMailbox(text: unknown): text is string {
  if (typeof text !== "string" || text.length > MAILBOX_MAX_LENGTH || NOT_IN_A_MAILBOX.test(text)) {
    return false;
  }

  const at = text.indexOf("@");

  return at > 0 && at === text.lastIndexOf("@") && at < text.length - 1;
}

/** Whether the text holds a control character, such as a new line or a tab. */
export function hasControlCharacter(text: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);
}

/** An address as the tables hold it: trimmed and in lower case. */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}
