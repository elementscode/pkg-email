import { Job } from "@elements/app";
import { deliver } from "../services";

export interface SendEmailJobFields {
  /** The id of the message's row in email.messages. */
  messageId: string;

  /** The content of the message. It is kept in the job's row and nowhere else. */
  html: string;
  text: string;
}

/**
 * Sends one recorded message in a worker, so a request never waits on the
 * mail service. `send` schedules it. A send that throws is tried again
 * with a longer wait each time, and the message's row says failed with the
 * error's text between tries.
 */
export class SendEmailJob extends Job<SendEmailJobFields> {
  static maxAttempts = 8;
  static timeoutMs = 60_000;

  run() {
    deliver(this.fields.messageId, this.fields.html, this.fields.text);
  }
}
