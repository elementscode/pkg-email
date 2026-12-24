import { BadgeVariant } from "@elements/ui/badge";
import { MessageStatus } from "./models";

/**
 * The time zone of the clock this code runs on, such as
 * "America/Los_Angeles". A page's load function puts the server's in its
 * data, so the server and the browser write a time in one zone, the one
 * the app's days are in.
 */
export function clockZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * A time such as "Dec 14, 2026, 9:05 AM" in a time zone, or "" for none.
 * With no time zone it is written in UTC and says so: "Dec 14, 2026, 9:05
 * AM UTC".
 */
export function minute(at: Date | string | null, timeZone: string = ""): string {
  if (!at) {
    return "";
  }

  const text = new Date(at).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timeZone || "UTC",
  });

  return timeZone === "" ? `${text} UTC` : text;
}

/** The badge a message's state is shown in. */
export function statusLook(status: MessageStatus): BadgeVariant {
  switch (status) {
    case MessageStatus.Delivered:
      return "success";

    case MessageStatus.Sent:
      return "info";

    case MessageStatus.Bounced:
    case MessageStatus.Complained:
    case MessageStatus.Failed:
      return "danger";

    case MessageStatus.Suppressed:
    case MessageStatus.Unsubscribed:
      return "warning";

    default:
      return "neutral";
  }
}
