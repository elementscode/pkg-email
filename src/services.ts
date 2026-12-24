import { NotFoundError, Sql, ValidationError, db, email, sql } from "@elements/app";
import {
  BounceKind,
  Message,
  MessageFilter,
  MessageKind,
  MessagePage,
  MessageStatus,
  OutgoingMessage,
  SendOutcome,
  SendResult,
  Subscription,
  SubscriptionStatus,
  Suppression,
  SuppressionFilter,
  SuppressionPage,
  SuppressionReason,
  UnsubscribeScope,
  VENDOR,
  normalizeAddress,
} from "./models";
import { EMAIL_ADDRESS_MAX_LENGTH, hasControlCharacter, isEmailAddress } from "./address";
import { linkFor, mailFor } from "./outgoing";

/* The columns of each table that its model holds, in one place so every
   query of a table returns the same row. */
const MESSAGE: Sql = sql`
  id,
  createdAt,
  address,
  userId,
  subject,
  kind,
  topic,
  idempotencyKey,
  status,
  sentAt,
  deliveredAt,
  bouncedAt,
  complainedAt,
  failedAt,
  suppressedAt,
  unsubscribedAt,
  bounceKind,
  error,
  vendor,
  vendorId
`;

const SUPPRESSION: Sql = sql`
  id,
  address,
  reason,
  messageId,
  suppressedAt
`;

const SUBSCRIPTION: Sql = sql`
  id,
  address,
  topic,
  status,
  changedAt
`;

/** How many rows a page of the message log or of the suppression list holds. */
export const PAGE_SIZE = 50;

/* ---------------------------------------------------------------------
   The suppression list
   --------------------------------------------------------------------- */

/**
 * The suppression of an address, or null when mail may be sent to it.
 *
 * @server
 */
export function findSuppression(address: string): Suppression | null {
  return db.query<Suppression>`
    select ${SUPPRESSION}
    from email.suppressions
    where address = ${normalizeAddress(address)}
  `.first() ?? null;
}

/**
 * Whether an address is on the suppression list.
 *
 * @server
 */
export function isSuppressed(address: string): boolean {
  return findSuppression(address) !== null;
}

/**
 * Puts an address on the suppression list and returns its row and whether
 * the address was added now. An address already on the list keeps its
 * first reason and message. The insert is one statement that does nothing
 * when the address has a row, so two reports of one bounce that arrive
 * together add the address once, and one of them returns `added` true.
 *
 * @server
 */
export function suppress(
  address: string,
  reason: SuppressionReason = SuppressionReason.Manual,
  messageId: string | null = null,
): { suppression: Suppression; added: boolean } {
  const normal = normalizeAddress(address);

  if (normal === "") {
    throw new ValidationError("An address is required.");
  }

  return db.tx(() => {
    const added = db.query<Suppression>`
      insert into email.suppressions (
        address,
        reason,
        messageId
      ) values (
        ${normal},
        ${reason},
        ${messageId}
      )
      on conflict (address) do nothing
      returning ${SUPPRESSION}
    `.first();

    if (added) {
      return { suppression: added, added: true };
    }

    const existing = db.query<Suppression>`
      select ${SUPPRESSION}
      from email.suppressions
      where address = ${normal}
    `.firstOrThrow("suppression not found");

    return { suppression: existing, added: false };
  });
}

/**
 * Takes an address off the suppression list by deleting its row, and
 * returns the row that was deleted. Mail is sent to the address again.
 *
 * @server
 */
export function unsuppress(id: string): Suppression {
  const suppression = db.query<Suppression>`
    delete from email.suppressions
    where id = ${id}
    returning ${SUPPRESSION}
  `.first();

  if (!suppression) {
    throw new NotFoundError("The address is not on the suppression list.");
  }

  return suppression;
}

/**
 * One page of the suppression list, the latest first, with the count of
 * every address that matches the filter. The filter's `address` keeps only
 * the addresses that contain the text.
 *
 * @server
 */
export function listSuppressions(filter: SuppressionFilter = {}): SuppressionPage {
  const text = `%${escapeLike(normalizeAddress(filter.address ?? ""))}%`;

  const total = db.query<{ count: number }>`
    select count(*)::int as count
    from email.suppressions
    where address like ${text}
  `.firstOrThrow("count returned no row").count;

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1) || 1), pages);

  const suppressions = db.query<Suppression>`
    select ${SUPPRESSION}
    from email.suppressions
    where address like ${text}
    order by
      suppressedAt desc,
      id desc
    limit ${PAGE_SIZE}
    offset ${(page - 1) * PAGE_SIZE}
  `.all();

  return { suppressions, total, page, pages };
}

/* Text for a like pattern, with the characters a pattern reads as
   wildcards written as themselves. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/* ---------------------------------------------------------------------
   Subscriptions
   --------------------------------------------------------------------- */

/**
 * What an address has said about marketing mail: one row per topic it has
 * answered for, and one with a null topic when it has answered for all
 * marketing mail.
 *
 * @server
 */
export function listSubscriptions(address: string): Subscription[] {
  return db.query<Subscription>`
    select ${SUBSCRIPTION}
    from email.subscriptions
    where address = ${normalizeAddress(address)}
    order by topic nulls first
  `.all();
}

/**
 * Whether marketing mail of a topic may be sent to an address. It may not
 * when the address has unsubscribed from all marketing mail, or from the
 * topic. A null topic asks about marketing mail with no topic.
 *
 * @server
 */
export function isSubscribed(address: string, topic: string | null = null): boolean {
  return db.query`
    select 1
    from email.subscriptions
    where address = ${normalizeAddress(address)}
      and status = ${SubscriptionStatus.Unsubscribed}
      and (
        topic is null
        or topic = ${topic}
      )
  `.empty();
}

function setSubscription(address: string, topic: string | null, status: SubscriptionStatus): Subscription {
  const normal = normalizeAddress(address);

  if (normal === "") {
    throw new ValidationError("An address is required.");
  }

  if (topic === null) {
    return db.query<Subscription>`
      insert into email.subscriptions (
        address,
        topic,
        status
      ) values (
        ${normal},
        null,
        ${status}
      )
      on conflict (address) where topic is null do update
      set
        status = excluded.status,
        changedAt = case
          when email.subscriptions.status = excluded.status then email.subscriptions.changedAt
          else now()
        end
      returning ${SUBSCRIPTION}
    `.firstOrThrow("insert returned no row");
  }

  return db.query<Subscription>`
    insert into email.subscriptions (
      address,
      topic,
      status
    ) values (
      ${normal},
      ${topic},
      ${status}
    )
    on conflict (address, topic) where topic is not null do update
    set
      status = excluded.status,
      changedAt = case
        when email.subscriptions.status = excluded.status then email.subscriptions.changedAt
        else now()
      end
    returning ${SUBSCRIPTION}
  `.firstOrThrow("insert returned no row");
}

/**
 * Records that an address takes no more marketing mail of a topic, or with
 * a null topic, no marketing mail at all. Doing it twice changes nothing.
 *
 * @server
 */
export function unsubscribe(scope: UnsubscribeScope): Subscription {
  return setSubscription(scope.address, scope.topic, SubscriptionStatus.Unsubscribed);
}

/**
 * Records that an address takes marketing mail of a topic again. The
 * address's answer for all marketing mail is set to subscribed too, when
 * it has one, because mail of the topic is not sent while that answer is
 * unsubscribed. With a null topic, only the answer for all marketing mail
 * is set, and a topic the address unsubscribed from stays so.
 *
 * @server
 */
export function resubscribe(scope: UnsubscribeScope): Subscription {
  return db.tx(() => {
    if (scope.topic !== null) {
      db.query`
        update email.subscriptions
        set
          status = ${SubscriptionStatus.Subscribed},
          changedAt = now()
        where address = ${normalizeAddress(scope.address)}
          and topic is null
          and status = ${SubscriptionStatus.Unsubscribed}
      `;
    }

    return setSubscription(scope.address, scope.topic, SubscriptionStatus.Subscribed);
  });
}

/* ---------------------------------------------------------------------
   Messages
   --------------------------------------------------------------------- */

/** @server */
export function findMessage(id: string): Message | null {
  return db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where id = ${id}
  `.first() ?? null;
}

/** @server */
export function findMessageByKey(idempotencyKey: string): Message | null {
  return db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where idempotencyKey = ${idempotencyKey}
  `.first() ?? null;
}

/** @server */
export function findMessageByVendorId(vendorId: string): Message | null {
  return db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where vendor = ${VENDOR}
      and vendorId = ${vendorId}
  `.first() ?? null;
}

/**
 * One page of the message log, newest first, with the count of every
 * message that matches the filter.
 *
 * @server
 */
export function listMessages(filter: MessageFilter = {}): MessagePage {
  const text = `%${escapeLike(normalizeAddress(filter.address ?? ""))}%`;
  const status = filter.status ?? null;

  const total = db.query<{ count: number }>`
    select count(*)::int as count
    from email.messages
    where address like ${text}
      and (
        ${status}::text is null
        or status = ${status}
      )
  `.firstOrThrow("count returned no row").count;

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1) || 1), pages);

  const messages = db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where address like ${text}
      and (
        ${status}::text is null
        or status = ${status}
      )
    order by
      createdAt desc,
      id desc
    limit ${PAGE_SIZE}
    offset ${(page - 1) * PAGE_SIZE}
  `.all();

  return { messages, total, page, pages };
}

function validate(message: OutgoingMessage): void {
  // `to` is text, never a list: Elements' email() sends to every address
  // of an array, and reads a string with a comma as several addresses.
  if (typeof message.to !== "string" || message.to.trim() === "" || !message.to.includes("@")) {
    throw new ValidationError("@elements/email: a message needs one address in `to`.");
  }

  // The length is checked before the text is trimmed. The trimmed address
  // is then checked, which is the one recorded and sent.
  if (message.to.length > EMAIL_ADDRESS_MAX_LENGTH || !isEmailAddress(normalizeAddress(message.to))) {
    throw new ValidationError("@elements/email: `to` is one address with no name. Send once for each person.");
  }

  if (typeof message.subject !== "string" || message.subject.trim() === "" || hasControlCharacter(message.subject)) {
    throw new ValidationError("@elements/email: a message needs a subject on one line.");
  }

  if (message.kind !== MessageKind.Transactional && message.kind !== MessageKind.Marketing) {
    throw new ValidationError("@elements/email: a message's kind is MessageKind.Transactional or MessageKind.Marketing.");
  }

  if (!message.idempotencyKey || message.idempotencyKey.trim() === "") {
    throw new ValidationError("@elements/email: a message needs an idempotencyKey.");
  }

  if (message.topic !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(message.topic)) {
    throw new ValidationError("@elements/email: a topic is lower case letters, digits and dashes, such as \"newsletter\".");
  }

  // A marketing message with no unsubscribe link throws here, before a row
  // is written.
  linkFor(message);
}

/* Why a message is not sent to its address now, or null when it is. */
function refusal(message: Pick<OutgoingMessage, "to" | "kind" | "topic">): SendOutcome | null {
  if (isSuppressed(message.to)) {
    return SendOutcome.Suppressed;
  }

  if (message.kind === MessageKind.Marketing && !isSubscribed(message.to, message.topic ?? null)) {
    return SendOutcome.Unsubscribed;
  }

  return null;
}

/**
 * Sends one message with Elements' `email()`, unless the address may not
 * be sent to, and returns what was done with the message's row.
 *
 *   email.send({
 *     to: order.email,
 *     subject: "Your receipt",
 *     body: new ReceiptEmail({ layout: email.layoutData(), receipt }),
 *     kind: "transactional",
 *     idempotencyKey: `receipt:${order.id}`,
 *   });
 *
 * - A message whose idempotency key was recorded before returns that row
 *   with `SendOutcome.Duplicate`, and nothing is sent. The one exception is
 *   a message whose send failed before the mail service accepted it: a
 *   second `send` with its key tries again.
 * - A message to an address on the suppression list is recorded as
 *   suppressed and returns `SendOutcome.Suppressed`.
 * - A marketing message to an address that has unsubscribed from its topic
 *   or from all marketing mail is recorded as unsubscribed and returns
 *   `SendOutcome.Unsubscribed`.
 * - A marketing message carries `unsubscribeUrl`, the link the app built
 *   from `getAppUrl()`, its unsubscribe route and `signToken()`. It is
 *   sent in the List-Unsubscribe header. Without one, `send` throws a
 *   `ValidationError` and records nothing.
 * - Any other message is given to `email()` with the headers of
 *   `headersFor`, and recorded as sent, with `SendOutcome.Sent`.
 * - When `email()` throws, the message is recorded as failed with the
 *   error's text, and the error is thrown again.
 *
 * The message's row is locked from the insert to the write of how the send
 * went, so two calls with one key send once. `email()` sends when it is
 * called, as `elements man email` says, so a message sent inside a
 * `db.tx()` that later rolls back has gone out. The body is not written to
 * email.messages.
 *
 * @server
 */
export function send(message: OutgoingMessage): SendResult {
  validate(message);

  const sending = db.tx(() => sendLocked(message));

  // The failure is thrown after the transaction commits, so the row keeps
  // the record of it.
  if (sending.failure !== null) {
    throw sending.failure;
  }

  return sending.result;
}

/* What `sendLocked` did: the outcome with the message's row, and the error
   `email()` threw or null. */
interface Sending {
  result: SendResult;
  failure: unknown;
}

/* The row of a message and whether this call may send it. A new key
   inserts the row. A key recorded before returns its row, locked, and that
   row is sent again only when its send failed before the mail service
   accepted it. One that was accepted and then rejected has a sentAt. */
function claim(message: OutgoingMessage): { row: Message; mine: boolean } {
  const inserted = db.query<Message>`
    insert into email.messages (
      address,
      userId,
      subject,
      kind,
      topic,
      idempotencyKey
    ) values (
      ${normalizeAddress(message.to)},
      ${message.userId ?? null},
      ${message.subject.trim()},
      ${message.kind},
      ${message.topic ?? null},
      ${message.idempotencyKey}
    )
    on conflict (idempotencyKey) do nothing
    returning ${MESSAGE}
  `.first();

  if (inserted) {
    return { row: inserted, mine: true };
  }

  const before = db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where idempotencyKey = ${message.idempotencyKey}
    for update
  `.firstOrThrow("message not found");

  return { row: before, mine: before.status === MessageStatus.Failed && before.sentAt === null };
}

/* Sends one message while its row is locked. `send` calls it in a
   transaction. */
function sendLocked(message: OutgoingMessage): Sending {
  const { row, mine } = claim(message);

  if (!mine) {
    return { result: { outcome: SendOutcome.Duplicate, message: row }, failure: null };
  }

  // The row says who the message is to, so a failed message that is tried
  // again is checked and sent as it was recorded.
  const recorded: OutgoingMessage = {
    ...message,
    to: row.address,
    subject: row.subject,
    kind: row.kind,
    topic: row.topic ?? undefined,
  };

  const refused = refusal(recorded);

  if (refused !== null) {
    return { result: { outcome: refused, message: markRefused(row.id, refused) }, failure: null };
  }

  try {
    email(mailFor(row.id, recorded));
  } catch (error) {
    const failed = recordFailure(row.id, (error as Error).message);

    return { result: { outcome: SendOutcome.Sent, message: failed ?? row }, failure: error };
  }

  const sent = db.query<Message>`
    update email.messages
    set
      sentAt = now(),
      failedAt = null,
      error = null
    where id = ${row.id}
    returning ${MESSAGE}
  `.firstOrThrow("message not found");

  return { result: { outcome: SendOutcome.Sent, message: sent }, failure: null };
}

function markRefused(id: string, outcome: SendOutcome): Message {
  if (outcome === SendOutcome.Suppressed) {
    return db.query<Message>`
      update email.messages
      set suppressedAt = now()
      where id = ${id}
      returning ${MESSAGE}
    `.firstOrThrow("message not found");
  }

  return db.query<Message>`
    update email.messages
    set unsubscribedAt = now()
    where id = ${id}
    returning ${MESSAGE}
  `.firstOrThrow("message not found");
}

/**
 * Records that a message failed, with what the mail service said.
 *
 * @server
 */
export function recordFailure(messageId: string, error: string): Message | null {
  return db.query<Message>`
    update email.messages
    set
      failedAt = now(),
      error = ${error.trim() === "" ? null : error.trim()}
    where id = ${messageId}
    returning ${MESSAGE}
  `.first() ?? null;
}

/**
 * Records the id Amazon SES gave a message. SES reports the id with each
 * event, and the first event of a message sets it.
 *
 * @server
 */
export function recordVendorId(messageId: string, vendorId: string): void {
  db.query`
    update email.messages
    set
      vendor = ${VENDOR},
      vendorId = ${vendorId}
    where id = ${messageId}
      and vendorId is null
  `;
}

/**
 * Records that the recipient's mail server accepted a message, and returns
 * the row. The first report sets the time, and a later one changes nothing.
 *
 * @server
 */
export function recordDelivered(messageId: string, at: Date = new Date()): Message | null {
  return db.query<Message>`
    update email.messages
    set deliveredAt = coalesce(deliveredAt, ${at})
    where id = ${messageId}
    returning ${MESSAGE}
  `.first() ?? null;
}

/**
 * Records that a message bounced, and returns the row and whether this is
 * the first report of the bounce.
 *
 * @server
 */
export function recordBounced(
  messageId: string,
  kind: BounceKind,
  error: string | null = null,
  at: Date = new Date(),
): { message: Message; first: boolean } | null {
  // The test for a first report is in the update, so two reports that
  // arrive together cannot both be the first.
  const message = db.query<Message>`
    update email.messages
    set
      bouncedAt = ${at},
      bounceKind = ${kind},
      error = ${error}
    where id = ${messageId}
      and bouncedAt is null
    returning ${MESSAGE}
  `.first();

  if (message) {
    return { message, first: true };
  }

  const before = findMessage(messageId);

  return before ? { message: before, first: false } : null;
}

/**
 * Records that the recipient marked a message as spam, and returns the row
 * and whether this is the first report of the complaint.
 *
 * @server
 */
export function recordComplained(
  messageId: string,
  at: Date = new Date(),
): { message: Message; first: boolean } | null {
  const message = db.query<Message>`
    update email.messages
    set complainedAt = ${at}
    where id = ${messageId}
      and complainedAt is null
    returning ${MESSAGE}
  `.first();

  if (message) {
    return { message, first: true };
  }

  const before = findMessage(messageId);

  return before ? { message: before, first: false } : null;
}
