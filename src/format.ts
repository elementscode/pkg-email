import { BadgeVariant } from "@elements/ui/badge";
import { MessageStatus } from "./models";

/* A time is shown in UTC, so the server and the browser write the same
   text wherever they are. */
const MINUTE: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
};

/** A time such as "Dec 14, 2026, 9:05 AM UTC", or "" for none. */
export function minute(at: Date | string | null): string {
  if (!at) {
    return "";
  }

  return `${new Date(at).toLocaleString("en-US", MINUTE)} UTC`;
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
    case MessageStatus.NotConfigured:
      return "warning";

    default:
      return "neutral";
  }
}
