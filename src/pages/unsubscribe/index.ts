import { Request, Response } from "@elements/app";
import { emailOptions } from "../../configure";
import { isSubscribed, unsubscribe } from "../../services";
import { readToken } from "../../token";

/**
 * What the unsubscribe page shows. title is the page's title, for the
 * app's <title>. valid is false for a link the signing secret did not
 * sign, and the other fields are then empty. token is the link's token,
 * which the page's buttons send back. topic is the key of the link's
 * topic, or null for a link to all marketing mail, and topicName is the
 * name to show for it. subscribed is whether marketing mail of the topic
 * is sent to the address now. done is true when this request unsubscribed
 * the address.
 */
export interface UnsubscribeData {
  title: string;
  valid: boolean;
  token: string;
  address: string;
  topic: string | null;
  topicName: string;
  brandName: string;
  subscribed: boolean;
  done: boolean;
}

/* The name the page shows for a topic: the one the app gave in the
   `topics` option, else the topic's key, else "marketing emails" for a
   link to all marketing mail. */
function nameOf(topic: string | null): string {
  if (topic === null) {
    return "marketing emails";
  }

  return emailOptions().topics[topic] ?? topic;
}

/**
 * Loads the unsubscribe page for the token in the route's `:token`
 * parameter. It asks for no session: the signed token is the permission.
 *
 * A GET shows the address, the topic and a button, and changes nothing,
 * because mail scanners open the links of a message. A POST unsubscribes
 * the address from the link's topic, which is what a mail program sends
 * when its own unsubscribe button is pressed (RFC 8058). A token that is
 * not valid sets the status 404.
 *
 * @server
 */
export default function load(req: Request, res: Response): UnsubscribeData {
  const token = String(req.params?.token ?? "");
  const scope = readToken(token);
  const brandName = emailOptions().brandName;

  if (!scope) {
    res.status(404);

    return {
      title: "Unsubscribe",
      valid: false,
      token: "",
      address: "",
      topic: null,
      topicName: "",
      brandName,
      subscribed: false,
      done: false,
    };
  }

  const posted = String(req.method ?? "").toUpperCase() === "POST";

  if (posted) {
    unsubscribe(scope);
  }

  return {
    title: "Unsubscribe",
    valid: true,
    token,
    address: scope.address,
    topic: scope.topic,
    topicName: nameOf(scope.topic),
    brandName,
    subscribed: isSubscribed(scope.address, scope.topic),
    done: posted,
  };
}
