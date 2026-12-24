import { db } from "@elements/app";
import { emailHooks } from "./configure";
import { BounceKind, Message, SuppressionReason, normalizeAddress } from "./models";
import { MESSAGE_TAG } from "./outgoing";
import {
  findMessage,
  findMessageByVendorId,
  recordBounced,
  recordComplained,
  recordDelivered,
  recordFailure,
  recordVendorId,
  suppress,
} from "./services";
import { SnsMessage, SnsType, confirmSubscription, snsTypeOf, verifySnsMessage } from "./sns";
import { EventKind, bounceKindOf, eventKindOf } from "./words";

/**
 * An event as Amazon SES publishes it to an SNS topic. A configuration
 * set's event names its kind in `eventType`, and a notification set on an
 * identity names it in `notificationType`. Only the fields this package
 * reads are listed.
 */
export interface SesEvent {
  eventType?: string;
  notificationType?: string;
  mail?: {
    messageId?: string;
    destination?: string[];
    tags?: Record<string, string[]>;
  };
  bounce?: {
    bounceType: string;
    timestamp?: string;
    bouncedRecipients?: { emailAddress: string; diagnosticCode?: string }[];
  };
  complaint?: {
    timestamp?: string;
    complainedRecipients?: { emailAddress: string }[];
  };
  delivery?: {
    timestamp?: string;
  };
  reject?: {
    reason?: string;
  };
}

/* The time an event names, or now when it names none. */
function timeOf(text: string | undefined): Date {
  const at = new Date(text ?? "");

  return Number.isNaN(at.getTime()) ? new Date() : at;
}

/* The message an event is about. `send` puts the id of the message's row
   in a message tag, and SES returns the tags with every event of a
   configuration set. An event with no tag is matched by the id SES gave
   the message. The first event of a message records that id. */
function messageOf(event: SesEvent): Message | null {
  const tagged = event.mail?.tags?.[MESSAGE_TAG]?.[0];
  const vendorId = event.mail?.messageId;
  let message: Message | null = null;

  if (tagged && /^[0-9a-f-]{36}$/i.test(tagged)) {
    message = findMessage(tagged);
  }

  if (!message && vendorId) {
    message = findMessageByVendorId(vendorId);
  }

  if (message && vendorId && message.vendorId === null) {
    recordVendorId(message.id, vendorId);

    return findMessage(message.id);
  }

  return message;
}

/* Puts the addresses of one event on the suppression list, and returns for
   each address, in the order given, whether it was added now. The
   addresses are written in address order whatever order the event lists
   them in. Each new address is held until the event's transaction ends, so
   two events that listed the same new addresses in opposite orders would
   each wait for the other, and Postgres would stop one with "deadlock
   detected". */
function suppressEach(addresses: string[], reason: SuppressionReason, messageId: string | null): boolean[] {
  const added = addresses.map(() => false);

  const inAddressOrder = addresses.map((unused, at) => at).sort((a, b) => {
    if (addresses[a] === addresses[b]) {
      return a - b;
    }

    return addresses[a] < addresses[b] ? -1 : 1;
  });

  for (const at of inAddressOrder) {
    added[at] = suppress(addresses[at], reason, messageId).added;
  }

  return added;
}

async function onBounce(event: SesEvent, message: Message | null): Promise<void> {
  const bounce = event.bounce;

  if (!bounce) {
    return;
  }

  const kind = bounceKindOf(bounce.bounceType);
  const recipients = bounce.bouncedRecipients ?? [];
  const said = recipients.map((recipient) => recipient.diagnosticCode ?? "").find((code) => code !== "") ?? null;
  const recorded = message ? recordBounced(message.id, kind, said, timeOf(bounce.timestamp)) : null;
  const addresses = recipients.map((recipient) => normalizeAddress(recipient.emailAddress));

  // Only a permanent bounce suppresses. A full mailbox or a busy server
  // is a transient bounce, and the next message may arrive.
  const added = kind === BounceKind.Permanent
    ? suppressEach(addresses, SuppressionReason.Bounce, message?.id ?? null)
    : addresses.map(() => false);

  for (const [at, address] of addresses.entries()) {
    // The hook is told of the first report only. Amazon SNS can deliver a
    // notification more than once.
    if (recorded ? recorded.first : added[at]) {
      await emailHooks().onBounced?.({
        address,
        kind,
        message: recorded?.message ?? null,
        suppressed: added[at],
      });
    }
  }
}

async function onComplaint(event: SesEvent, message: Message | null): Promise<void> {
  const complaint = event.complaint;

  if (!complaint) {
    return;
  }

  const recorded = message ? recordComplained(message.id, timeOf(complaint.timestamp)) : null;

  const addresses = (complaint.complainedRecipients ?? []).map((recipient) => normalizeAddress(recipient.emailAddress));
  const added = suppressEach(addresses, SuppressionReason.Complaint, message?.id ?? null);

  for (const [at, address] of addresses.entries()) {
    if (recorded ? recorded.first : added[at]) {
      await emailHooks().onComplained?.({
        address,
        message: recorded?.message ?? null,
      });
    }
  }
}

/**
 * Records one Amazon SES event whose SNS signature was verified: a
 * delivery, a bounce, a complaint or a reject, against the message it is
 * about. A permanent bounce and a complaint put the address on the
 * suppression list. The record, the suppression and the app's `onBounced`
 * or `onComplained` hook run in one transaction, so a hook that throws
 * rolls back the record, and Amazon SNS sends the notification again.
 *
 * @server
 */
export async function handleEvent(event: SesEvent): Promise<void> {
  const kind = eventKindOf(event.eventType ?? event.notificationType ?? "");

  if (kind === EventKind.Other) {
    return;
  }

  await db.tx(async () => {
    const message = messageOf(event);

    switch (kind) {
      case EventKind.Delivery:
        if (message) {
          recordDelivered(message.id, timeOf(event.delivery?.timestamp));
        }

        break;

      case EventKind.Bounce:
        await onBounce(event, message);
        break;

      case EventKind.Complaint:
        await onComplaint(event, message);
        break;

      case EventKind.Reject:
        if (message) {
          recordFailure(message.id, `Amazon SES rejected the message: ${event.reject?.reason ?? "no reason given"}`);
        }

        break;
    }
  });
}

/** What the webhook did with a request. */
export enum WebhookOutcome {
  /** The body is not an SNS message Amazon signed for the configured topic. Nothing was read from it. */
  Refused,

  /** A subscription of the webhook to the topic was confirmed. */
  Confirmed,

  /** An Amazon SES event was handled. */
  Handled,

  /** A signed message with nothing to record, such as an unsubscribe confirmation. */
  Ignored,
}

/**
 * Takes the body of a request Amazon SNS posted to the webhook. A body
 * that is not JSON, or that `verifySnsMessage` refuses, returns
 * `WebhookOutcome.Refused` and nothing in it is acted on. A verified
 * SubscriptionConfirmation is confirmed, and a verified Notification is
 * handled as an Amazon SES event.
 *
 * @server
 */
export async function receiveNotification(body: Buffer | string): Promise<WebhookOutcome> {
  let message: SnsMessage;

  try {
    message = JSON.parse(typeof body === "string" ? body : body.toString("utf8")) as SnsMessage;
  } catch {
    return WebhookOutcome.Refused;
  }

  if (!(await verifySnsMessage(message))) {
    return WebhookOutcome.Refused;
  }

  switch (snsTypeOf(message.Type)) {
    case SnsType.SubscriptionConfirmation:
      return (await confirmSubscription(message)) ? WebhookOutcome.Confirmed : WebhookOutcome.Refused;

    case SnsType.Notification:
      await handleEvent(JSON.parse(message.Message) as SesEvent);

      return WebhookOutcome.Handled;
  }

  return WebhookOutcome.Ignored;
}
