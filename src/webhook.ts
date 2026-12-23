import { Request, Response } from "@elements/app";
import { WebhookOutcome, receiveNotification } from "./events";

/**
 * The route Amazon SNS posts to. It has no session, so the signature of the
 * SNS message is verified instead. Amazon SNS posts JSON with a text/plain
 * content type, so the body is read as the bytes that were sent. A handler
 * that throws answers 500 and Amazon SNS sends the notification again.
 */
export default async function route(req: Request, res: Response) {
  const outcome = await receiveNotification(req.bytes());

  if (outcome === WebhookOutcome.Refused) {
    res.status(403).send("refused");

    return;
  }

  return "ok";
}
