import { AuthError, ForbiddenError, Request, Response, equal, getAppUrl, session, test } from "@elements/app";
import * as email from "./index";
import { EmailAction, MessageKind, SendOutcome } from "./models";
import loadMessages from "./pages/messages";
import NewsletterEmail from "./testing/sample";

/*
 * A configure call with the onBounced and onComplained hooks, which no
 * scaffold passes yet, as the README's hooks table types them. The build
 * type checks the call, and the test runs it.
 */

const config = {
  mail: {
    signingSecret: "secret-one",
    brandName: "Services",
  },
};

/* The roles of each user id, in place of the app's users table, and the one
   function of @elements/auth the README's hook calls. */
const ROLES = new Map<string, string[]>();

const auth = {
  requireRoles(roles: string[]): void {
    const held = ROLES.get(session.userId()) ?? [];

    if (!roles.every((role) => held.includes(role))) {
      throw new ForbiddenError();
    }
  },
};

function configureAsTheReadmeDoes(): void {
  email.configure(config.mail, {
    authorize: (action) => {
      switch (action) {
        case EmailAction.ReadLog:
        case EmailAction.ManageSuppressions:
          auth.requireRoles(["owner"]);

          return true;

        default:
          return false;
      }
    },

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

  test("the setup example's authorize allows an owner and refuses a user with another role, a user with none and nobody", async () => {
    configureAsTheReadmeDoes();

    const owner = crypto.randomUUID();
    const staff = crypto.randomUUID();
    const req = { params: {}, query: {} } as unknown as Request;

    ROLES.set(owner, ["owner"]);
    ROLES.set(staff, ["staff"]);

    async function refused(call: () => unknown): Promise<boolean> {
      try {
        await call();
      } catch (error) {
        return error instanceof ForbiddenError || error instanceof AuthError;
      }

      return false;
    }

    equal(await refused(() => loadMessages(req, {} as Response)), true);

    for (const [userId, want] of [[owner, false], [staff, true], [crypto.randomUUID(), true]] as const) {
      session.login(userId);

      equal(await refused(() => loadMessages(req, {} as Response)), want);
      equal(await refused(() => email.addSuppression("not an address")), want);

      session.logout();
    }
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
