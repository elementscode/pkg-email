import { NotFoundError, ValidationError } from "@elements/app";
import { authorize } from "./configure";
import { EMAIL_ADDRESS_MAX_LENGTH, isEmailAddress } from "./address";
import { EmailAction, Subscription, Suppression, SuppressionReason, normalizeAddress } from "./models";
import { resubscribe, suppress, unsubscribe, unsuppress } from "./services";
import { readToken } from "./token";

/* The id of a suppression as Postgres returns it: a UUID in lowercase with its four dashes. */
const SUPPRESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Takes an address off the suppression list. The suppressions page calls
 * it.
 *
 * @rpc
 */
export function removeSuppression(id: string): Suppression {
  // Any other value names no row, and is refused before the hook is asked:
  // Postgres would read an id in capitals, or a list holding one id, as
  // that row's id.
  if (typeof id !== "string" || !SUPPRESSION_ID.test(id)) {
    throw new NotFoundError("The address is not on the suppression list.");
  }

  authorize(EmailAction.ManageSuppressions);

  return unsuppress(id);
}

/**
 * Puts an address on the suppression list by hand. The suppressions page
 * calls it.
 *
 * @rpc
 */
export function addSuppression(address: string): Suppression {
  authorize(EmailAction.ManageSuppressions);

  // The length is checked before the text is trimmed or read.
  if (
    typeof address !== "string" ||
    address.length > EMAIL_ADDRESS_MAX_LENGTH ||
    !isEmailAddress(normalizeAddress(address))
  ) {
    throw new ValidationError("Enter an email address.");
  }

  return suppress(address, SuppressionReason.Manual).suppression;
}

/* The unsubscribe page is open to anyone who has a link, so these two
   functions have no authorize call. The signed token is the permission: it
   names one address and one topic, and only the signing secret makes one. */

function scopeOf(token: string) {
  const scope = readToken(token);

  if (!scope) {
    throw new ValidationError("This unsubscribe link is not valid.");
  }

  return scope;
}

/**
 * Unsubscribes the address of an unsubscribe link. With `all` true the
 * address takes no more marketing mail of any topic. Otherwise it takes no
 * more of the link's topic.
 *
 * @rpc
 */
export function unsubscribeWithToken(token: string, all: boolean = false): Subscription {
  const scope = scopeOf(token);

  return unsubscribe({
    address: scope.address,
    topic: all ? null : scope.topic,
  });
}

/**
 * Subscribes the address of an unsubscribe link again, to the link's topic.
 *
 * @rpc
 */
export function resubscribeWithToken(token: string): Subscription {
  return resubscribe(scopeOf(token));
}
