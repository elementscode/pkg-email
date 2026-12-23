import { equal, getAppUrl, test } from "@elements/app";
import * as email from "./index";
import { MessageKind, SendOutcome } from "./models";
import NewsletterEmail from "./testing/sample";

/*
 * The README's example of the onBounced and onComplained hooks, which no
 * reference app passes yet. The configure call below is the call the README
 * prints, with an authorize hook that allows everything in place of the
 * app's own, so the build type checks it, and the test runs it.
 */

const config = {
  mail: {
    signingSecret: "secret-one",
    brandName: "Services",
  },
};

function configureAsTheReadmeDoes(): void {
  email.configure(config.mail, {
    authorize: () => true,

    onBounced: (event) => {
      if (event.suppressed) {
        console.log(`${event.address} bounced, and no more mail is sent to it`);
      }
    },

    onComplained: (event) => {
      console.log(`${event.address} marked a message as spam`);
    },
  });
}

interface Reader {
  id: string;
  email: string;
  name: string;
}

interface Issue {
  id: string;
  subject: string;
}

/* The README's example of the unsubscribe link: the app's URL, the path
   the app's index.ts routes the unsubscribe page at, and the signed token. */
function unsubscribeUrl(address: string, topic: string | null): string {
  return `${getAppUrl()}/email/unsubscribe/${email.signToken({ address, topic })}`;
}

/* The README's example of a marketing message. NewsletterEmail stands for
   an email template of the app with the attributes layout and name. */
function sendIssue(issue: Issue, reader: Reader) {
  const link = unsubscribeUrl(reader.email, "newsletter");

  return email.send({
    to: reader.email,
    kind: MessageKind.Marketing,
    topic: "newsletter",
    unsubscribeUrl: link,
    subject: issue.subject,
    body: new NewsletterEmail({ layout: email.layoutData(link), name: reader.name }),
    userId: reader.id,
    idempotencyKey: `issue:${issue.id}:${reader.id}`,
  });
}

/* The tests are nested in one block so they run one after another: they
   share the options that configure() sets. */
test("the readme's examples", () => {
  test("the configure call with onBounced and onComplained sets the options", () => {
    configureAsTheReadmeDoes();

    equal(email.layoutData().brandName, "Services");
  });

  test("a marketing message is sent once for one key", () => {
    configureAsTheReadmeDoes();

    const reader = {
      id: crypto.randomUUID(),
      email: `ada.${crypto.randomUUID().slice(0, 8)}@readmetest.example`,
      name: "Ada",
    };

    const issue = { id: "12", subject: "The December issue" };

    equal(sendIssue(issue, reader).outcome, SendOutcome.Sent);
    equal(sendIssue(issue, reader).outcome, SendOutcome.Duplicate);

    /* The link's token names the reader and the topic. */
    const token = unsubscribeUrl(reader.email, "newsletter").split("/").pop();

    equal(email.readToken(token), { address: reader.email, topic: "newsletter" });

    email.configure({ signingSecret: "secret-one" });
  });
});
