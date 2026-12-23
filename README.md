# @elements/email

Every email an Elements app sends goes through this package. A feature
package (password resets, receipts, a newsletter) writes the content of its
own email and calls `send`. This package puts the content inside the app's one
layout, records the message, sends it in a job, and records what Amazon SES
reports about it afterwards: delivered, bounced or marked as spam. The package
keeps a suppression list of addresses that no mail is sent to, and a record of
who has unsubscribed from which marketing mail.

## What Elements Provides and What This Package Adds

Elements sends mail itself. The package calls Elements for each of these and
has no mail transport of its own:

- `email()` and the `Email` class in `@elements/app` send one message over
  SMTP, with any headers the caller gives. `elements man deploy/email`
  connects the app to Amazon SES over SMTP, so a message this package sends
  goes to Amazon SES with the SMTP settings of the app's `email` config. The
  package makes no HTTP call to Amazon SES and holds no AWS key.
- With the app's `email.live` false, Elements writes each message to the
  server log in place of sending it. A message sent in a job is written to the
  job log: `elements logs -service job`. The package calls `email()` the same
  way for either value and records the message as `sent`.
- An `.ehtml` template with the `@email` build tag is an email template. The
  build puts its CSS in one `<style>` tag and makes its links absolute. The
  package's layout is such a template.
- `@elements/ui/email` is the baseline stylesheet for email. The layout
  imports it.
- A `Job` runs in a worker with retries. `send` schedules one for each message.

The package adds what Elements does not have: the record of each message, the
idempotency key, the suppression list, unsubscribes with signed links and the
`List-Unsubscribe` headers, the webhook that reads Amazon's delivery, bounce
and complaint notifications, the one layout, and three pages.

## Tables

The tables are in the `email` Postgres schema. One migration in
`src/migrations/` creates them, and every statement in it can run twice.

| Table | Columns besides `id`, `createdAt` and `updatedAt` |
|---|---|
| `email.messages` | `address`, `userId` (`uuid`, null for none), `subject`, `kind` (`email.messageKind`), `topic` (null for none), `idempotencyKey` (unique), `sentAt`, `deliveredAt`, `bouncedAt`, `complainedAt`, `failedAt`, `suppressedAt`, `unsubscribedAt`, `status` (`email.messageStatus`, generated), `bounceKind` (`email.bounceKind`, null unless bounced), `error`, `vendor`, `vendorId`. |
| `email.suppressions` | `address` (unique), `reason` (`email.suppressionReason`), `messageId` (the message whose bounce or complaint added the address, `on delete set null`), `suppressedAt`. |
| `email.subscriptions` | `address`, `topic` (null for all marketing mail), `status` (`email.subscriptionStatus`), `changedAt`. One row for each address and topic, and one for each address with a null topic. |

The body of a message is not stored in these tables. `email.messages` keeps
the address, the subject and the times, so the log holds no private content
and stays small. The body is in the job's row in `elements.jobs` until the job
has run. Elements deletes a completed job's row after 24 hours and a failed
job's row after 30 days (`elements man jobs`, "Retention").

`createdAt` of a message is the time it was queued. Each other time is null
until the message reaches that state. `status` is not written: Postgres
computes it from the times, so the two cannot disagree. A message has the
first state in this list that it has a time for: `complained`, `bounced`,
`delivered`, `failed`, `sent`, `suppressed`, `unsubscribed`, and `queued` when
it has none. `failed` is before `sent` because Amazon SES
can accept a message and reject it afterwards. That message has a `sentAt` and
a `failedAt`, its state is `failed`, and `error` holds the reason Amazon SES
gave. The job does not send it again.

Every address is stored trimmed and in lower case, and check constraints
refuse any other form. A topic is lower case letters, digits and dashes, such
as `newsletter`, and a check constraint refuses any other form.

`vendor` is `ses` and `vendorId` is the id Amazon SES gave the message. Both
are null until the first notification about the message arrives, because
Elements' `email()` does not return the id the SMTP server answers with. Each
message is matched to its notifications by a message tag instead (see "The
Webhook").

`email.messages.userId` is the id of the app's user, such as
`identity.users.id`. The app fills the column. The column has no foreign key,
because the users table belongs to another package.

Removing a suppression deletes its row, and mail is sent to the address
again. An address that bounces after it was removed gets a new row.

An address with no row in `email.subscriptions` has never unsubscribed, and
marketing mail is sent to it.

## Enums

Each Postgres enum has a TypeScript enum with the same labels, exported from
`@elements/email` and `@elements/email/models`.

| Postgres type | TypeScript enum | Labels |
|---|---|---|
| `email.messageKind` | `MessageKind` | `transactional`, `marketing` |
| `email.messageStatus` | `MessageStatus` | `queued`, `sent`, `delivered`, `bounced`, `complained`, `failed`, `suppressed`, `unsubscribed` |
| `email.bounceKind` | `BounceKind` | `permanent`, `transient`, `undetermined` |
| `email.suppressionReason` | `SuppressionReason` | `bounce`, `complaint`, `manual` |
| `email.subscriptionStatus` | `SubscriptionStatus` | `subscribed`, `unsubscribed` |

`SendOutcome` (`queued`, `duplicate`, `suppressed`, `unsubscribed`) is what
`send` returns and is not stored. `EmailAction` (`ReadLog`,
`ManageSuppressions`) is what the `authorize` hook is given.

A `transactional` message is one the person caused by an action in the app:
a password reset they asked for, a receipt for a payment they made. It is sent
whatever the person has unsubscribed from.
Every other message is `marketing`. A marketing message has an unsubscribe
link and is not sent to an address that has unsubscribed.

`sent` means Elements' `email()` returned for the message with no error.

## Configure

Call `configure` once, in the app's `setup/packages.ts`. The web server, each
job worker and each test worker run that file, so the job that sends a message
has the same options as the request that queued it.

```ts setup/packages.ts
import config from "#config";
import { AuthError, session } from "@elements/app";
import * as email from "@elements/email";
import { EmailAction } from "@elements/email";
import { requireAdmin } from "#app/shared/guard";

email.configure(config.mail, {
  authorize: (action) => {
    if (!session.isLoggedIn()) {
      throw new AuthError();
    }

    switch (action) {
      case EmailAction.ReadLog:
        // Every signed in person may read the log.
        break;

      case EmailAction.ManageSuppressions:
        requireAdmin();
        break;
    }

    // Only true allows the action.
    return true;
  },
  onBounced: (event) => {
    // event.address, event.kind, event.message, event.suppressed
  },
  onComplained: (event) => {
    // event.address, event.message
  },
});
```

The options are a section of the app's `config.jsoc`. The section is not named
`email`, because that name is the block Elements reads its SMTP settings from.

```jsoc config.jsoc
mail: {
  fromAddress: "hello@example.com",
  fromName: "Example Co",
  configurationSet: env("SES_CONFIGURATION_SET", ""),
  snsTopicArn: env("SES_SNS_TOPIC_ARN", ""),
  signingSecret: env("EMAIL_SIGNING_SECRET", ""),
  path: "/email",
  brandName: "Example Co",
  accentColor: "#2563eb",
  postalAddress: "1 Example Street, Springfield",
  topics: { newsletter: "the newsletter" },
},
```

| Option | Type | Default | Meaning |
|---|---|---|---|
| `fromAddress` | `string \| null` | `null` | The address mail is from. `null` uses `email.from` of the app's config. |
| `fromName` | `string \| null` | `null` | The name shown with the from address. |
| `replyTo` | `string \| null` | `null` | The address a reply goes to. `null` uses `email.replyTo` of the app's config. |
| `configurationSet` | `string \| null` | `null` | The name of the Amazon SES configuration set that publishes events to the SNS topic. |
| `snsTopicArn` | `string \| null` | `null` | The ARN of the Amazon SNS topic. The webhook refuses every notification from another topic, and refuses all of them while this is not set. |
| `signingSecret` | `string \| null` | `null` | The secret that signs unsubscribe links. Required: `configure` throws `NoSigningSecretError` without one. |
| `baseUrl` | `string \| null` | `null` | The app's public address with no path, such as `https://example.com`. Unsubscribe links start with it. `null` uses `getAppUrl()`. |
| `path` | `string` | `"/email"` | The path the app routes the pages under. |
| `unsubscribePath` | `string \| null` | `null` | The path the app routes the unsubscribe page at, with no token, such as `/email/unsubscribe`. An app passes it when its staff pages are under a path only signed in people can open. `null` is `path` followed by `/unsubscribe`. |
| `brandName` | `string` | `""` | The name in the header and the footer of every message. |
| `logoUrl` | `string \| null` | `null` | The address of a logo for the header. `null` shows the brand name as text. |
| `logoWidth` | `number` | `140` | The width of the logo in pixels. |
| `accentColor` | `string` | `"#2563eb"` | The color of links, buttons and the header's rule: six hex digits after a `#`. Any other form throws. |
| `postalAddress` | `string \| null` | `null` | The company's postal address, shown in the footer of every message. |
| `topics` | `Record<string, string>` | `{}` | The name the unsubscribe page shows for each topic key. A topic with no name is shown by its key. |

An option left as `""` is the same as one left out.

`configure` throws `NoSigningSecretError` when `signingSecret` is left out,
and the error's message names the option. The app then fails when it starts,
and not later when it sends its first marketing message. Each environment
file sets `EMAIL_SIGNING_SECRET`, `config/env/development.env` included.

The SMTP host, user and
password stay in the app's `email` block, which reads them from the
environment file. This package is given none of them and writes none of them
anywhere.

| Hook | Type | When it is called |
|---|---|---|
| `authorize` | `(action: EmailAction) => boolean \| Promise<boolean>` | Before a staff page loads and before a function that changes the suppression list runs. It must return `true` to allow the action. A hook that returns `false` or nothing, a hook that throws, and no hook all refuse. The package throws `ForbiddenError` with no message for a hook that returns `false` or nothing. With no hook, the `ForbiddenError` has a message that says to pass an `authorize` function. An error the hook throws is thrown unchanged. |
| `onBounced` | `(event: BounceEvent) => unknown` | The first time a bounce of a message is reported. `event` has `address`, `kind`, `message` (null for a message this database does not hold) and `suppressed`. |
| `onComplained` | `(event: ComplaintEvent) => unknown` | The first time a recipient marks a message as spam. `event` has `address` and `message`. |
| `transport` | `(email: Email) => unknown` | In place of sending. A test passes one that records what it was given. |
| `fetch` | `(url: string) => Promise<string>` | In place of the global `fetch` for Amazon's signing certificate and the address that confirms a subscription. A test passes one. |

`onBounced` and `onComplained` run inside the `db.tx()` that records the
event. A hook that throws rolls back the record and the suppression, the
webhook answers 500, and Amazon SNS sends the notification again.

| `EmailAction` | Guards |
|---|---|
| `ReadLog` | The `load` of the messages page and of the suppressions page. |
| `ManageSuppressions` | `addSuppression` and `removeSuppression`. |

The unsubscribe page and its two functions call no `authorize`. The signed
token in the link is the permission.

## Sending

```ts
import { MessageKind, SendOutcome, send } from "@elements/email";

const result = send({
  to: user.email,
  subject: "Reset your password",
  html: `<p>Hello ${escapeHtml(user.name)},</p><p><a class="button" href="${url}">Choose a new password</a></p>`,
  text: `Hello ${user.name},\n\nChoose a new password: ${url}`,
  kind: MessageKind.Transactional,
  userId: user.id,
  idempotencyKey: `reset:${reset.id}`,
});

if (result.outcome === SendOutcome.Suppressed) {
  // No mail is sent to this address.
}
```

| Field | Type | Meaning |
|---|---|---|
| `to` | `string` | One address with no name. Send once for each person, so each has a row. |
| `subject` | `string` | One line. |
| `html` | `string` | The content, with no `<html>` or `<body>`. It is written into the layout as it is, so the sender escapes any text a person typed. Links are absolute. A link with the class `button` is drawn as a button in the accent color. |
| `text` | `string` | The same content as plain text. |
| `kind` | `MessageKind`, or `"transactional"` or `"marketing"` | Why the message is sent. |
| `topic` | `string`, optional | A key the sender defines, in lower case letters, digits and dashes, such as `newsletter`. A person can unsubscribe from one topic. |
| `userId` | `string`, optional | The id of the app's user. |
| `idempotencyKey` | `string` | The sender's key for this message. A job that runs twice calls `send` with the same key, and the second call sends nothing. |

`send` returns `{ outcome, message }`, where `message` is the row.

| `outcome` | What happened |
|---|---|
| `SendOutcome.Queued` | The message is recorded and a `SendEmailJob` is scheduled. |
| `SendOutcome.Duplicate` | A message with the same key was recorded before. `message` is that row. No job is scheduled. |
| `SendOutcome.Suppressed` | The address is on the suppression list. The message is recorded as `suppressed`. No job is scheduled and Amazon SES is not called. |
| `SendOutcome.Unsubscribed` | A marketing message to an address that has unsubscribed from its topic or from all marketing mail. The message is recorded as `unsubscribed`. No job is scheduled and Amazon SES is not called. |

`send` does not wait on the mail server. The job calls `deliver` in a worker.
`deliver` reads the suppression list and the subscriptions again, gives the
message to Elements, and records it as `sent`. When the mail server refuses the message or cannot be
reached, the message is recorded as `failed` with the error's text and the job
is tried again, up to eight times, with a longer wait each time. `deliver`
locks the message's row in one transaction from the read to the write of how
the send went, so two runs of one job send the message once.

Called inside a `db.tx()`, `send` writes the row and the job in that
transaction, so the message is sent only when the transaction commits.

Every message has two Amazon SES headers: `X-SES-MESSAGE-TAGS` with the id of
its row, and `X-SES-CONFIGURATION-SET` when `configurationSet` is set. A
marketing message also has `List-Unsubscribe` with its signed link and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), so a mail
program shows its own unsubscribe button.

## Sending From a Feature Package

A feature package does not import this package. It declares a hook, and the
app passes `send` to it. The feature package's five lines:

```ts
// In the feature package's hooks interface.
sendEmail?: (message: EmailMessage) => unknown;

// Where the feature package sends.
await newsletterHooks().sendEmail?.({
  to: reader.email, subject: issue.subject, html: issue.html, text: issue.text,
  kind: "marketing", topic: "newsletter", idempotencyKey: `issue:${issue.id}:${reader.id}`,
});
```

`EmailMessage` is an interface the feature package declares itself, with the
fields of the table in "Sending" and `kind: "transactional" | "marketing"`.
`send` takes the kind as that string, so the feature package needs no enum
from this package.

The app connects the two in `setup/packages.ts`:

```ts setup/packages.ts
import * as email from "@elements/email";
import * as newsletter from "@elements/newsletter";

email.configure(config.mail, { authorize: authorizeEmail });
newsletter.configure(config.newsletter, { sendEmail: email.send });
```

The newsletter package keeps its own list of readers. Before it sends an
issue it needs no check of its own for unsubscribes or bounces: `send` returns
`SendOutcome.Unsubscribed` or `SendOutcome.Suppressed` for a reader who gets
no mail.

`@elements/password` has such a hook. With no `sendEmail` it sends its reset
email by calling Elements' `email()` with its own `reset-email` template. For
the reset email to go through this package, the app passes the same function:

```ts setup/packages.ts
password.configure(config.password, { sendEmail: email.send });
```

`password` then calls the hook with the content of its reset email as an HTML
string with no `<html>` or `<body>`, `kind: "transactional"` and an
`idempotencyKey` made from the id of the reset's row.

To look at a message in a browser before any is sent, return `preview` from a
route on a local machine:

```ts index.ts
if (!isDeployMachine()) {
  app.route("/dev/emails/news", () => email.preview({
    to: "ada@example.com",
    subject: "December news",
    html: "<h1>December</h1><p>What changed this month.</p>",
    kind: "marketing",
    topic: "newsletter",
  }));
}
```

## The Layout

Every message is rendered by one template, `src/emails/layout/index.ehtml`,
with the `@email` build tag. It shows the logo or the brand name over a rule in
the accent color, the sender's content, and a footer with the brand name, the
postal address and, for a marketing message, the unsubscribe link. The text
part ends with the same footer under a `-- ` line.

The layout is one column 560 pixels wide at most, with one table for the
header. Its CSS uses fixed pixel and hex values and no media query. Each text
color is set together with the background it is read on, so a mail program
that changes colors for its dark mode changes both. The logo has a width and
the brand name as its alt text, so the header reads the same with images off.

## The Webhook

`@elements/email/router` has one route, `POST /sns`, which Amazon SNS posts
to. The app mounts the router under its `path`:

```ts index.ts
import { router as emailRouter } from "@elements/email/router";

app.route("/email/hooks/*", emailRouter);
```

The route has no session. It accepts a request only when all of these hold:

- The body is an SNS message whose `Type` is `Notification`,
  `SubscriptionConfirmation` or `UnsubscribeConfirmation`.
- Its `TopicArn` is the `snsTopicArn` option.
- Its `SigningCertURL` is an `https` address whose host is exactly
  `sns.<region>.amazonaws.com`, for the region in the topic's ARN. A
  certificate at any other host is not fetched.
- Its `Signature` is a signature of the message's signed fields by that
  certificate's key, checked with Node's `crypto` (SHA256 with RSA for
  `SignatureVersion` 2, SHA1 with RSA for 1).

Any other request is answered 403 and nothing in it is acted on.

A `SubscriptionConfirmation` is confirmed by fetching its `SubscribeURL`, only
when that address is also at `sns.<region>.amazonaws.com`. A `Notification`
holds one Amazon SES event:

| Event | What is recorded |
|---|---|
| Delivery | `deliveredAt`. |
| Bounce, `Permanent` | `bouncedAt`, `bounceKind` `permanent`, the recipient server's answer in `error`. The address is added to `email.suppressions` with the reason `bounce`. `onBounced` is called. |
| Bounce, `Transient` or `Undetermined` | `bouncedAt` and `bounceKind`. The address is not suppressed. `onBounced` is called with `suppressed` false. |
| Complaint | `complainedAt`. The address is added to `email.suppressions` with the reason `complaint`. `onComplained` is called. |
| Reject | `failedAt` and the reason in `error`. The message's state is `failed`, also when Amazon SES had accepted it first. |
| Send, Open, Click, Rendering Failure, DeliveryDelay, Subscription | Nothing. |

An event type or a bounce type that Amazon SES does not document throws, and
the webhook answers 500.

An event is matched to its message by the `emailMessageId` message tag, which
`send` sets and a configuration set returns with every event. An event with no
tag is matched by `vendorId`. A permanent bounce or a complaint about a
message this database does not hold still suppresses the address.

Amazon SNS can deliver one notification twice. The second delivery changes
nothing and calls no hook.

## Pages

The package has no `<html>` page. Each page is a folder with a `load` function
and a template, and the app routes it from a page of its own
(`elements man packages`, "Pages from a Package").

| Folder | Tag | Data type | Path in an app | What `load` checks |
|---|---|---|---|---|
| `pages/messages` | `<Messages>` | `MessagesData` | `<path>/messages` | `EmailAction.ReadLog`. Reads `status`, `q` and `page` from the query. |
| `pages/suppressions` | `<Suppressions>` | `SuppressionsData` | `<path>/suppressions` | `EmailAction.ReadLog`. `canManage` is whether `ManageSuppressions` is allowed. |
| `pages/unsubscribe` | `<Unsubscribe>` | `UnsubscribeData` | `<path>/unsubscribe/:token` | The signed token. No session. |

The messages page lists the log, newest first, 50 to a page, with a filter by
state and by a part of the address. The suppressions page lists the addresses,
the latest first, 50 to a page, and reads `page` from the query. For a person
who may manage them, it adds an address and removes one.

The unsubscribe page must be routed for every method. A GET shows the address
and the topic with an Unsubscribe button, and changes nothing, because mail
scanners open the links of a message. A POST unsubscribes the address from the
link's topic: a mail program posts to the link when its own unsubscribe button
is pressed. After either, the page says what was done and has a Subscribe
again button. A link whose token is not valid is answered 404.

```ts app/pages/email/unsubscribe/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/email/pages/unsubscribe";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/email/unsubscribe/template.ehtml
import "./style.css";
import type { UnsubscribeData } from "@elements/email/pages/unsubscribe";
import { Unsubscribe } from "@elements/email/pages/unsubscribe/template";

<html lang="en" (data: UnsubscribeData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <main class="container">
      <Unsubscribe {data} />
    </main>
  </body>
</html>
```

```ts index.ts
import messages from "#app/pages/email/messages";
import suppressions from "#app/pages/email/suppressions";
import unsubscribe from "#app/pages/email/unsubscribe";

app.route("/email/hooks/*", emailRouter);
app.route("/email/messages", messages);
app.route("/email/suppressions", suppressions);
app.route("/email/unsubscribe/:token", unsubscribe);
```

## Functions

Exported from `@elements/email`. Each has the `@server` build tag unless it is
marked `@rpc`.

| Function | What it does |
|---|---|
| `configure(opts?, hooks?): void` | Sets the options and hooks. |
| `send(message): SendResult` | Records a message and schedules its job. |
| `deliver(messageId, html, text): Message` | Sends a recorded message. The job calls it. |
| `preview(message)` | The layout around a message, as a template a route returns. |
| `renderEmail(messageId, message): Email` | The laid out message as an Elements `Email`, not sent. |
| `layoutBody(subject, html, text, link?)` | The layout around content, as the `body` of Elements' `email()`. |
| `headersFor(messageId, link): Record<string, string>` | The headers a message is sent with. |
| `findMessage(id)`, `findMessageByKey(idempotencyKey)` | One message, or null. |
| `listMessages(filter?): MessagePage` | One page of the log, with the count of all that match. |
| `isSuppressed(address): boolean`, `findSuppression(address)` | Whether an address is on the suppression list, and its row. |
| `suppress(address, reason?, messageId?)` | Adds an address. Returns the row and whether it was added now. |
| `unsuppress(id): Suppression` | Removes a suppression by deleting its row, and returns the row. |
| `listSuppressions(filter?): SuppressionPage` | One page of the list, the latest first, with the count of all that match. The filter has `address` and `page`. |
| `isSubscribed(address, topic?): boolean` | Whether marketing mail of the topic may be sent to the address. |
| `unsubscribe({ address, topic }): Subscription` | Unsubscribes from a topic, or from all marketing mail with a null topic. |
| `resubscribe({ address, topic }): Subscription` | Subscribes again. With a topic, the answer for all marketing mail is set to subscribed too. |
| `signToken(scope)`, `readToken(token)`, `unsubscribeUrl(scope)` | The token of an unsubscribe link, the address and topic of a token (null when it is not valid), and the link. |
| `receiveNotification(body): WebhookOutcome` | What the webhook route calls with the request's bytes. |
| `verifySnsMessage(message): boolean` | Whether Amazon SNS signed a message for the configured topic. |
| `handleEvent(event): void` | Records one verified Amazon SES event. |
| `addSuppression(address): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `removeSuppression(id): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `unsubscribeWithToken(token, all?): Subscription` | `@rpc`. The token is the permission. |
| `resubscribeWithToken(token): Subscription` | `@rpc`. The token is the permission. |

## Set Up Amazon SES

`elements man deploy/email` does steps 1, 2, 3 and 7 from the terminal. The
other steps are done once in the AWS console. Use one AWS region for every
step.

1. Verify the domain. In Amazon SES, open Identities, choose Create identity,
   choose Domain, and enter the domain mail is from.
2. Turn on DKIM. Keep Easy DKIM selected. Amazon shows three CNAME records.
   Add them where the domain's DNS is managed, and add a TXT record named
   `_dmarc.<domain>` with the value `v=DMARC1; p=none;` when the domain has
   none. Wait until the identity says Verified.
3. Leave the sandbox. A new account sends only to addresses it has verified.
   In Amazon SES, open Account dashboard and choose Request production access.
   Give the website's address and say what mail the app sends and how a person
   unsubscribes. Amazon answers by email, usually within a day.
4. Create the SNS topic. In Amazon SNS, open Topics, choose Create topic,
   choose Standard, and name it, for example `mail-events`. Copy the topic's
   ARN into `SES_SNS_TOPIC_ARN` in `config/env/production.env`.
5. Create the configuration set. In Amazon SES, open Configuration sets and
   choose Create set. Name it, for example `app-events`. Open its Event
   destinations tab and choose Add destination. Select the event types
   Deliveries, Bounces, Complaints and Rejects, choose Amazon SNS as the
   destination, and choose the topic from step 4. Put the set's name in
   `SES_CONFIGURATION_SET` in `production.env`.
6. Set the signing secret. Put a long random value in `EMAIL_SIGNING_SECRET`
   in `production.env`, for example the output of `openssl rand -hex 32`.
   Changing the value later makes every unsubscribe link already sent stop
   working.
7. Create the SMTP credentials. In Amazon SES, open SMTP settings and choose
   Create SMTP credentials. Put them in `production.env`:
   `EMAIL_LIVE=true`, `SMTP_HOST=email-smtp.<region>.amazonaws.com`,
   `SMTP_PORT=587`, `SMTP_USER` and `SMTP_PASSWORD`.
8. Deploy the app. The webhook refuses every notification until the deployed
   app has the topic's ARN.
9. Subscribe the webhook. In Amazon SNS, open the topic and choose Create
   subscription. Choose the protocol HTTPS and enter
   `https://<domain>/email/hooks/sns`. Leave raw message delivery off. Amazon
   posts a confirmation to the webhook, the package confirms it, and the
   subscription's status changes to Confirmed.
10. Test each event. Send one message to each of Amazon's test addresses:
    `success@simulator.amazonses.com`, `bounce@simulator.amazonses.com` and
    `complaint@simulator.amazonses.com`. The messages page shows the first as
    Delivered, the second as Bounced and the third as Complained, and the
    suppressions page lists the second and third addresses.

## Tests

`elements test` runs the tests. No test calls Amazon. A `transport` hook
records each message in place of sending it, and a key pair made in the test
stands in for Amazon's SNS signing certificate.

- `src/test.ts`: `send` and each outcome, the idempotency key, `deliver` and
  each state, the headers, the layout, each Amazon SES event, the webhook, the
  suppression list, subscriptions, the message log, each page's `load` and
  template, and each `EmailAction`.
- `src/sns.test.ts`: the text Amazon signs, a valid signature for
  `SignatureVersion` 1 and 2, and the refusal of a changed message, another
  key, a missing signature, a certificate at another host, an unknown type and
  another topic.
- `src/token.test.ts`: a token read back, the refusal of a changed address, a
  changed signature and another secret, and `configure` with no secret.
- `src/rollback.test.ts`: a hook that throws rolls back the bounce and the
  suppression. It commits for real and removes its rows.
