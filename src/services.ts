import { Email, NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import { emailHooks, isConfigured, settle } from "./configure";
import { SendEmailJob } from "./jobs/send-email";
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
import { linkFor, renderEmail } from "./render";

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
  notConfiguredAt,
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
        ${reason}::email.suppressionReason,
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
      and status = ${SubscriptionStatus.Unsubscribed}::email.subscriptionStatus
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
        ${status}::email.subscriptionStatus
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
      ${status}::email.subscriptionStatus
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
          status = ${SubscriptionStatus.Subscribed}::email.subscriptionStatus,
          changedAt = now()
        where address = ${normalizeAddress(scope.address)}
          and topic is null
          and status = ${SubscriptionStatus.Unsubscribed}::email.subscriptionStatus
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
        ${status}::email.messageStatus is null
        or status = ${status}::email.messageStatus
      )
  `.firstOrThrow("count returned no row").count;

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1) || 1), pages);

  const messages = db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where address like ${text}
      and (
        ${status}::email.messageStatus is null
        or status = ${status}::email.messageStatus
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
  if (normalizeAddress(message.to) === "" || !normalizeAddress(message.to).includes("@")) {
    throw new ValidationError("@elements/email: a message needs one address in `to`.");
  }

  if (/[\s,;<>]/.test(normalizeAddress(message.to))) {
    throw new ValidationError("@elements/email: `to` is one address with no name. Send once for each person.");
  }

  if (message.subject.trim() === "" || /[\r\n]/.test(message.subject)) {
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
 * Records a message and schedules the job that sends it, and returns what
 * was done with the message's row. Nothing here waits on the mail service.
 *
 * - A message whose idempotency key was recorded before returns that row
 *   with `SendOutcome.Duplicate`, and nothing is sent.
 * - A message to an address on the suppression list is recorded as
 *   suppressed and returns `SendOutcome.Suppressed`. No job is scheduled.
 * - A marketing message to an address that has unsubscribed from its topic
 *   or from all marketing mail is recorded as unsubscribed and returns
 *   `SendOutcome.Unsubscribed`. No job is scheduled.
 * - Any other message is recorded as queued, with `SendOutcome.Queued`.
 *
 * Called inside a `db.tx()`, the row and the job are part of that
 * transaction, so a message is sent only when the transaction commits. The
 * body is given to the job and is not written to email.messages.
 *
 * @server
 */
export function send(message: OutgoingMessage): SendResult {
  validate(message);

  // The unsubscribe link is made now, so a marketing message with no
  // signing secret throws here, in the caller, and not later in the job.
  linkFor(message);

  return db.tx(() => {
    const row = db.query<Message>`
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
        ${message.kind}::email.messageKind,
        ${message.topic ?? null},
        ${message.idempotencyKey}
      )
      on conflict (idempotencyKey) do nothing
      returning ${MESSAGE}
    `.first();

    if (!row) {
      return {
        outcome: SendOutcome.Duplicate,
        message: findMessageByKey(message.idempotencyKey) as Message,
      };
    }

    const refused = refusal(message);

    if (refused !== null) {
      return { outcome: refused, message: markRefused(row.id, refused) };
    }

    new SendEmailJob({
      messageId: row.id,
      html: message.html,
      text: message.text,
    }).schedule({ idempotencyKey: `@elements/email:${row.id}` });

    return { outcome: SendOutcome.Queued, message: row };
  });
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

/* Hands a laid out message to the transport: the app's `transport` hook
   when one was passed, else Elements' own mail server. The hook is waited
   for, so a transport that fails after a wait is recorded as a failure. */
function transmit(email: Email): void {
  const hook = emailHooks().transport;

  if (hook) {
    settle(hook(email));

    return;
  }

  email.send();
}

/**
 * Sends a recorded message, and records how it went. The job that `send`
 * schedules calls it in a worker.
 *
 * - A message that is not queued or failed was dealt with before, and its
 *   row is returned with nothing sent, so a job that runs twice sends once.
 *   So is a message the mail service accepted and then rejected.
 * - The message's row is locked from the read to the write of how the send
 *   went, in one transaction. A second run of the job that starts while
 *   the first is sending waits for the lock, then reads the row as sent
 *   and sends nothing.
 * - The suppression list and the subscriptions are read again, because a
 *   bounce or an unsubscribe can arrive between `send` and the job.
 * - With `isConfigured()` false, the message is given to Elements, which
 *   writes it to the server log, and it is recorded as not configured.
 * - A transport that throws records the message as failed with the error's
 *   text, and the error is thrown again so the job is tried again.
 *
 * @server
 */
export function deliver(messageId: string, html: string, text: string): Message {
  const outcome = db.tx(() => deliverLocked(messageId, html, text));

  // The failure is thrown after the transaction commits, so the row keeps
  // the record of it.
  if (outcome.failure !== null) {
    throw outcome.failure;
  }

  return outcome.message;
}

/* What `deliverLocked` did: the message's row, and the error the transport
   threw or null. */
interface Delivery {
  message: Message;
  failure: unknown;
}

/* Sends one message while its row is locked. `deliver` calls it in a
   transaction. */
function deliverLocked(messageId: string, html: string, text: string): Delivery {
  const row = db.query<Message>`
    select ${MESSAGE}
    from email.messages
    where id = ${messageId}
    for update
  `.first();

  if (!row) {
    throw new NotFoundError(`@elements/email: no message has the id ${messageId}.`);
  }

  // A failed message is sent again only when the mail service never
  // accepted it. One that was accepted and then rejected has a sentAt.
  if ((row.status !== MessageStatus.Queued && row.status !== MessageStatus.Failed) || row.sentAt !== null) {
    return { message: row, failure: null };
  }

  const message: OutgoingMessage = {
    to: row.address,
    subject: row.subject,
    html,
    text,
    kind: row.kind,
    topic: row.topic ?? undefined,
    userId: row.userId ?? undefined,
    idempotencyKey: row.idempotencyKey,
  };

  const refused = refusal(message);

  if (refused !== null) {
    return { message: markRefused(row.id, refused), failure: null };
  }

  try {
    transmit(renderEmail(row.id, message));
  } catch (error) {
    const failed = recordFailure(row.id, (error as Error).message);

    return { message: failed ?? row, failure: error };
  }

  if (!isConfigured()) {
    const logged = db.query<Message>`
      update email.messages
      set
        notConfiguredAt = now(),
        failedAt = null,
        error = null
      where id = ${row.id}
      returning ${MESSAGE}
    `.firstOrThrow("message not found");

    return { message: logged, failure: null };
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

  return { message: sent, failure: null };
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
      bounceKind = ${kind}::email.bounceKind,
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
