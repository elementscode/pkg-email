import { BounceKind } from "./models";

/**
 * The bounce kind for the word Amazon SES uses in `bounce.bounceType`. A
 * word SES does not document throws.
 *
 * @server
 */
export function bounceKindOf(word: string): BounceKind {
  switch (word) {
    case "Permanent":
      return BounceKind.Permanent;

    case "Transient":
      return BounceKind.Transient;

    case "Undetermined":
      return BounceKind.Undetermined;
  }

  throw new Error(`@elements/email: Amazon SES sent a bounce type this package does not know: "${word}".`);
}

/** What an Amazon SES event means to a message. */
export enum EventKind {
  Delivery,
  Bounce,
  Complaint,
  Reject,

  /** An event the package records nothing for, such as a send, an open or a click. */
  Other,
}

/**
 * The event kind for the word Amazon SES uses in `eventType`, or in
 * `notificationType` for a notification set on an identity.
 *
 * @server
 */
export function eventKindOf(word: string): EventKind {
  switch (word) {
    case "Delivery":
      return EventKind.Delivery;

    case "Bounce":
      return EventKind.Bounce;

    case "Complaint":
      return EventKind.Complaint;

    case "Reject":
      return EventKind.Reject;

    case "Send":
    case "Open":
    case "Click":
    case "Rendering Failure":
    case "DeliveryDelay":
    case "Subscription":
    case "AmazonSesTestNotification":
      return EventKind.Other;
  }

  throw new Error(`@elements/email: Amazon SES sent an event type this package does not know: "${word}".`);
}
