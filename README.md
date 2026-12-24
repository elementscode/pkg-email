# @elements/email

This package adds four things to the email an Elements app sends: a layout
template that every email of the app puts its content in, a suppression list
of addresses that no mail is sent to, a record of who has unsubscribed from
which marketing mail, and a webhook that records what Amazon SES reports about
each message: delivered, bounced or marked as spam. The app writes each email
as an Elements email template and sends it with this package's `send`, which
checks the suppression list and the unsubscribes and then calls Elements'
`email()`.

## Integration

### Install

```bash Terminal
elements install @elements/email
```

### Config Keys

The section is named `mail`, because Elements reads its SMTP settings from
the `email` section.

```jsoc config.jsoc
mail: {
  signingSecret: env("EMAIL_SIGNING_SECRET", ""),
},
```

```text config/env/development.env
EMAIL_SIGNING_SECRET=development-only-email-signing-secret
```

`signingSecret` signs the token of every unsubscribe link. `configure` throws
`NoSigningSecretError` without one, in development too. Every other key has a
working default and is listed under "Configuration".

### Setup

```ts setup/packages.ts
import config from "#config";
import * as email from "@elements/email";

email.configure(config.mail, {
  authorize: () => true,
});
```

This `authorize` lets every visitor open the messages page and the
suppressions page. An app with `@elements/auth` returns `true` only for a
signed-in user: `authorize: () => auth.currentUser() !== undefined`.

An email is a template of the app with the `@email` build tag. The template
puts its content inside the package's `<Layout>`, and the app sends it with
`send`. `userId` is the id of the app's user, a UUID.

```ehtml app/emails/welcome/index.ehtml
import "#app/shared/styles/email.css";
import type { LayoutData } from "@elements/email/models";
import { Layout } from "@elements/email/emails/layout/template";

/** @email */
<html lang="en" (
  layout: LayoutData,
  name: string,
)>
  <head>
    <title>Welcome</title>
  </head>
  <body class="email welcome">
    <Layout data={layout}>
      <p>Welcome, {name}.</p>
    </Layout>
  </body>
</html>
```

```ts app/shared/welcome.ts
import * as email from "@elements/email";
import { MessageKind } from "@elements/email/models";
import WelcomeEmail from "#app/emails/welcome";

/** @server */
export function sendWelcome(userId: string, address: string, name: string) {
  return email.send({
    to: address,
    subject: "Welcome",
    body: new WelcomeEmail({ layout: email.layoutData(), name }),
    kind: MessageKind.Transactional,
    userId,
    idempotencyKey: `welcome:${userId}`,
  });
}
```

A transactional message is one the person caused by an action in the app,
such as a password reset. It needs `to`, `subject`, `body`, `kind` and
`idempotencyKey`, and `userId` is optional. Every other message
is `MessageKind.Marketing`, and a marketing message also needs
`unsubscribeUrl`, the full address of the app's unsubscribe page with a signed
token. The app passes the same address to `layoutData`, which puts the link
in the layout's footer. "Emails" has a marketing message.

### Routes

The messages page works by itself. It lists every message `send` recorded.

```ts index.ts
import emailMessages from "#app/pages/email/messages";

app.route("/email/messages", emailMessages);
```

```ts app/pages/email/messages/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/email/pages/messages";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/email/messages/template.ehtml
import "#app/shared/styles/page.css";
import type { MessagesData } from "@elements/email/pages/messages";
import { Messages } from "@elements/email/pages/messages/template";

<html lang="en" (data: MessagesData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Messages {data} />
  </body>
</html>
```

No page of the package links to another page, so no template takes `links`.
The other two pages are written the same way, and the router is mounted with
one line:

- `app.route("/email/suppressions", emailSuppressions)`: `pages/suppressions`,
  `SuppressionsData`, `<Suppressions {data} />`.
- `app.route("/email/unsubscribe/:token", emailUnsubscribe)`:
  `pages/unsubscribe`, `UnsubscribeData`, `<Unsubscribe {data} />`. A
  marketing message needs this page. A person opens it without signing in.
- `app.route("/email/hooks/*", emailRouter)`, with
  `import { router as emailRouter } from "@elements/email/router"`. Amazon
  SNS posts to `/email/hooks/sns` without a session.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/email/messages` | Sent Email | `mail` |

### Hooks

`authorize` is the one hook an app must pass. A package that has an email to
send reports it through a hook of its own, such as `onResetRequested` of
`@elements/auth-password` or `sendInvoice` of `@elements/accounting-invoices`,
and the app's function for that hook calls `send`. The app's `@email`
template has the attributes `layout`, `data` and `url`, and its `<body>`
holds `<Layout data={layout}>` around that package's body template, such as
`<ResetBody {data} {url} />`.

```ts app/shared/reset.ts
import { getAppUrl } from "@elements/app";
import type { ResetEmailData } from "@elements/auth-password/models";
import * as email from "@elements/email";
import { MessageKind } from "@elements/email/models";
import ResetEmail from "#app/emails/reset";

/** @server */
export function sendReset(data: ResetEmailData): void {
  const url = `${getAppUrl()}/account/reset/${data.token}`;

  email.send({
    to: data.to,
    subject: data.subject,
    body: new ResetEmail({ layout: email.layoutData(), data, url }),
    kind: MessageKind.Transactional,
    userId: data.userId,
    idempotencyKey: `password-reset:${data.resetId}`,
  });
}
```

The app passes it as `authPassword.configure({}, { onResetRequested: sendReset })`.

`elements scaffold show services` describes the services scaffold, which uses
this package in `setup/packages.ts` and
`app/pages/email/messages/template.ehtml`.

## Exports

Exported from `@elements/email`. Each has the `@server` build tag unless it is
marked `@rpc`.

| Function | What it does |
|---|---|
| `configure(opts?, hooks?): void` | Sets the options and hooks. |
| `send(message: OutgoingMessage): SendResult` | Checks the suppression list and the unsubscribes, calls Elements' `email()`, and records the message. Emails has the fields of `OutgoingMessage` and of the `{ outcome, message }` it returns. It sends over the SMTP settings of the app's `email` section and not through an Amazon API, and it schedules no retry of a message that failed. |
| `layoutData(unsubscribeUrl?: string \| null): LayoutData` | What `<Layout>` is passed as `data`: the `brandName`, `logoUrl`, `logoWidth`, `accentColor` and `postalAddress` options with `unsubscribeUrl`. The app passes the answer on and builds none of it. With an unsubscribe link, the layout's footer has that link. |
| `findMessage(id)`, `findMessageByKey(idempotencyKey)` | One message, or null. |
| `listMessages(filter?): MessagePage` | One page of the log, as `{ messages, total, page, pages }`. The filter is `{ status?, address?, page? }`. |
| `isSuppressed(address): boolean`, `findSuppression(address)` | Whether an address is on the suppression list, and its row. |
| `suppress(address, reason?, messageId?)` | Adds an address. Returns the row and whether it was added now. |
| `unsuppress(id): Suppression` | Removes a suppression by deleting its row, and returns the row. |
| `listSuppressions(filter?): SuppressionPage` | One page of the list, the latest first, with the count of all that match. The filter has `address` and `page`. |
| `isSubscribed(address, topic?): boolean` | Whether marketing mail of the topic may be sent to the address. |
| `unsubscribe({ address, topic }): Subscription` | Unsubscribes from a topic, or from all marketing mail with a null topic. |
| `resubscribe({ address, topic }): Subscription` | Subscribes again. With a topic, the answer for all marketing mail is set to subscribed too. |
| `signToken({ address, topic }): string`, `readToken(token)` | The signed token of an unsubscribe link, and the address and topic of a token (null when it is not valid). |
| `receiveNotification(body): WebhookOutcome` | What the webhook route calls with the request's bytes. |
| `verifySnsMessage(message): boolean` | Whether Amazon SNS signed a message for the configured topic. |
| `handleEvent(event): void` | Records one verified Amazon SES event. |
| `addSuppression(address): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `removeSuppression(id): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `unsubscribeWithToken(token, all?): Subscription` | `@rpc`. The token is the permission. |
| `resubscribeWithToken(token): Subscription` | `@rpc`. The token is the permission. |

## Hooks

| Hook | Type | When it is called |
|---|---|---|
| `authorize` | `(action: EmailAction) => boolean \| Promise<boolean>` | Before the messages page or the suppressions page loads and before a function that changes the suppression list runs. Only `true` allows the action. With no hook, the `ForbiddenError` has a message that says to pass one. An error the hook throws is thrown unchanged. |
| `onBounced` | `(event: BounceEvent) => unknown` | The first time a bounce of a message is reported. `event` has `address`, `kind`, `message` (null for a message this database does not hold) and `suppressed`. |
| `onComplained` | `(event: ComplaintEvent) => unknown` | The first time a recipient marks a message as spam. `event` has `address` and `message`. |
| `fetch` | `(url: string) => Promise<string>` | In place of the global `fetch` for Amazon's signing certificate and the address that confirms a subscription. A test passes one. |

The package adds a bounced or complaining address to the suppression list
itself, so an app passes `onBounced` and `onComplained` only to keep its own
record. Both run inside the `db.tx()` that records the event. A hook that
throws rolls back the record and the suppression, the webhook answers 500,
and Amazon SNS sends the notification again.

## Pages

| Folder | Tag | Data type | What `load` checks |
|---|---|---|---|
| `pages/messages` | `<Messages>` | `MessagesData` | `EmailAction.ReadLog`. Reads `status`, `q` and `page` from the query. |
| `pages/suppressions` | `<Suppressions>` | `SuppressionsData` | `EmailAction.ReadLog`. `canManage` is whether `ManageSuppressions` is allowed. |
| `pages/unsubscribe` | `<Unsubscribe>` | `UnsubscribeData` | The signed token in `req.params.token`. No session. |

- The messages page and the suppressions page list 50 rows to a page, the
  latest first. The messages page filters by state and by a part of the
  address (`?status=sent&q=ada&page=2`).
- The menu entry of the suppressions page in the services scaffold is
  "Suppressed Addresses" with the icon `at-sign`. The unsubscribe page has no
  menu entry.
- The unsubscribe page is routed for every method. A GET shows the address
  and the topic with an Unsubscribe button, and changes nothing, because mail
  scanners open the links of a message. A POST unsubscribes the address: a
  mail program posts to the link when its own unsubscribe button is pressed.
  A link whose token is not valid is answered 404.

## Configuration

`configure(opts?: EmailOptions, hooks?: EmailHooks): void`. An option left as
`""` is the same as one left out. The SMTP host, user and password stay in
the app's `email` section.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `signingSecret` | `string \| null` | `null` | The secret that signs the token of an unsubscribe link. Required. Production needs a long random value, and changing it makes every unsubscribe link already sent stop working. |
| `fromAddress` | `string \| null` | `null` | The address mail is from. `null` uses `email.from` of the app's config. |
| `fromName` | `string \| null` | `null` | The name shown with the from address. |
| `replyTo` | `string \| null` | `null` | The address a reply goes to. `null` uses `email.replyTo` of the app's config. |
| `configurationSet` | `string \| null` | `null` | The name of the Amazon SES configuration set that publishes events to the SNS topic. Production needs it. |
| `snsTopicArn` | `string \| null` | `null` | The ARN of the Amazon SNS topic. The webhook refuses every notification from another topic, and refuses all of them while this is not set. Production needs it. |
| `brandName` | `string` | `""` | The name in the header and the footer of the layout. |
| `logoUrl` | `string \| null` | `null` | The address of a logo for the layout's header. `null` shows the brand name as text. |
| `logoWidth` | `number` | `140` | The width of the logo in pixels. |
| `accentColor` | `string` | `"#2563eb"` | The color of the rule under the layout's header: six hex digits after a `#`. Any other form throws. |
| `postalAddress` | `string \| null` | `null` | The company's postal address, shown in the footer of the layout. |
| `topics` | `Record<string, string>` | `{}` | The name the unsubscribe page shows for each topic key. A topic with no name is shown by its key. |

## Emails

`<Layout>` is exported from `@elements/email/emails/layout/template`. It is
one column 560 pixels wide at most, and its CSS uses fixed pixel and hex
values.

| Slot | What the layout shows when the slot is empty |
|---|---|
| `header` | The logo, or the brand name as text when `logoUrl` is null, over a rule in the accent color. |
| default | The content of the message. |
| `footer` | The brand name and the postal address. |

The unsubscribe link of a marketing message is drawn under the `footer` slot,
so an app that fills the slot keeps the link.

`send` takes an `OutgoingMessage` with these fields and returns
`{ outcome, message }`, where `message` is the row. In development the
`config.jsoc` of a new app sets `email.live` to `false`: Elements sends no
email and writes each one to the log of the job worker, which
`elements logs -service job` prints, and `send` records the message as
`sent`. The delivery, bounce and complaint times come from Amazon SES alone.
With another SMTP provider `send` works and those times stay null.

| Field | Type | Meaning |
|---|---|---|
| `to` | `string` | One address with no name. Send once for each person, so each has a row. |
| `subject` | `string` | One line. |
| `body` | `EmailBody` | An instance of an email template of the app. `send` passes it to `email()` unchanged. |
| `kind` | `MessageKind`, or `"transactional"` or `"marketing"` | Why the message is sent. |
| `topic` | `string`, optional | A key the sender defines, such as `newsletter`. A person can unsubscribe from one topic. |
| `unsubscribeUrl` | `string`, required for a marketing message | It starts with `http://` or `https://`. `send` puts it in the `List-Unsubscribe` header with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). A marketing message without one throws a `ValidationError` and nothing is recorded. |
| `userId` | `string`, optional | The id of the app's user, a UUID. |
| `idempotencyKey` | `string` | The sender's key for this message. A job that runs twice calls `send` with the same key, and the second call sends nothing. |

| `outcome` | What happened |
|---|---|
| `SendOutcome.Sent` | `email()` was called with the message and returned. The message is recorded as `sent`. |
| `SendOutcome.Duplicate` | A message with the same key was recorded before. `message` is that row. `email()` is not called. |
| `SendOutcome.Suppressed` | The address is on the suppression list. The message is recorded as `suppressed`. `email()` is not called. |
| `SendOutcome.Unsubscribed` | A marketing message to an address that has unsubscribed from its topic or from all marketing mail. The message is recorded as `unsubscribed`. `email()` is not called. |

When `email()` throws, `send` records the message as `failed` with the
error's text and throws the error again. A second `send` with the same key
then tries again. `send` locks the message's row from the insert to the write
of how the send went, so two calls with one key call `email()` once.

`send` calls `email()` before it returns, so a message sent inside a
`db.tx()` that rolls back afterwards has gone out. To send only after a
transaction commits, schedule a job inside the transaction and call `send` in
the job's `run()`.

The app builds the unsubscribe link of a marketing message: `getAppUrl()`,
the path its `index.ts` routes the unsubscribe page at, and the token
`signToken` makes for the address and the topic. A null topic is a link to
all marketing mail. `NewsletterEmail` is an email template of the app with
the attributes `layout` and `name`.

```ts app/shared/newsletter.ts
import { getAppUrl } from "@elements/app";
import * as email from "@elements/email";
import { MessageKind } from "@elements/email/models";
import NewsletterEmail from "#app/emails/newsletter";

interface Reader {
  id: string;
  email: string;
  name: string;
}

interface Issue {
  id: string;
  subject: string;
}

/* The app's URL, the path index.ts routes the unsubscribe page at, and the signed token. */
function unsubscribeUrl(address: string, topic: string | null): string {
  return `${getAppUrl()}/email/unsubscribe/${email.signToken({ address, topic })}`;
}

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
```

## Webhooks

`@elements/email/router` has one route, `POST /sns`, relative to the path the
app mounts the router at. The route answers 403 unless the body is an SNS
message for the topic in `snsTopicArn`, signed by a certificate at
`sns.<region>.amazonaws.com` for the region in the topic's ARN. A
`SubscriptionConfirmation` is confirmed by fetching its `SubscribeURL`, only
when that address is also at `sns.<region>.amazonaws.com`. A `Notification`
holds one Amazon SES event:

| Event | What is recorded |
|---|---|
| Delivery | `deliveredAt`. |
| Bounce, `Permanent` | `bouncedAt`, `bounceKind` `permanent`, the recipient server's answer in `error`. The address is added to `email.suppressions` with the reason `bounce`. `onBounced` is called. |
| Bounce, `Transient` or `Undetermined` | `bouncedAt` and `bounceKind`. The address is not suppressed. `onBounced` is called with `suppressed` false. |
| Complaint | `complainedAt`. The address is added to `email.suppressions` with the reason `complaint`. `onComplained` is called. |
| Reject | `failedAt` and the reason in `error`. |
| Send, Open, Click, Rendering Failure, DeliveryDelay, Subscription | Nothing. |

- An event type or a bounce type that Amazon SES does not document throws,
  and the webhook answers 500.
- `send` sets two headers on every message: `X-SES-MESSAGE-TAGS` with the id
  of the message's row, and `X-SES-CONFIGURATION-SET` when `configurationSet`
  is set. An event is matched to its message by that tag, and by `vendorId`
  when the event has no tag.
- A permanent bounce or a complaint about a message this database does not
  hold still suppresses the address.
- Amazon SNS can deliver one notification twice. The second delivery changes
  nothing and calls no hook.

`elements man deploy/email` verifies the domain, turns on DKIM, asks Amazon
for production access and creates the SMTP credentials. The events need three
more steps in the AWS console, in the same AWS region:

1. In Amazon SNS, create a Standard topic. Its ARN is `SES_SNS_TOPIC_ARN`.
2. In Amazon SES, create a configuration set with an event destination of
   the type Amazon SNS for Deliveries, Bounces, Complaints and Rejects, and
   choose the topic. The set's name is `SES_CONFIGURATION_SET`.
3. Deploy the app, then create a subscription of the topic with the protocol
   HTTPS and the address of the webhook, such as
   `https://<domain>/email/hooks/sns`, with raw message delivery off. The
   package confirms the subscription.

Amazon's test addresses check each event: `success@simulator.amazonses.com`,
`bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com`.

## Permissions

| `EmailAction` | Functions that pass it |
|---|---|
| `ReadLog` | The `load` of the messages page and of the suppressions page. |
| `ManageSuppressions` | `addSuppression` and `removeSuppression`. |

The unsubscribe page and its two functions call no `authorize`. The signed
token in the link is the permission.

## Tables

The tables are in the `email` Postgres schema. Each has `id`, `createdAt` and
`updatedAt`.

| Table | Columns |
|---|---|
| `email.messages` | `address`, `userId` (`uuid`, null for none, the id of the app's user, no foreign key), `subject`, `kind` (`email.messageKind`), `topic` (null for none), `idempotencyKey` (unique), `sentAt`, `deliveredAt`, `bouncedAt`, `complainedAt`, `failedAt`, `suppressedAt`, `unsubscribedAt`, `status` (`email.messageStatus`, generated), `bounceKind` (`email.bounceKind`, null unless bounced), `error`, `vendor`, `vendorId`. |
| `email.suppressions` | `address` (unique), `reason` (`email.suppressionReason`), `messageId` (the message whose bounce or complaint added the address, `on delete set null`), `suppressedAt`. |
| `email.subscriptions` | `address`, `topic` (null for all marketing mail), `status` (`email.subscriptionStatus`), `changedAt`. One row for each address and topic, and one for each address with a null topic. |

- The body of a message is not stored.
- `createdAt` of a message is the time `send` was called for it. Each other
  time is null until the message reaches that state.
- Postgres computes `status` from the times. A message has the first state in
  this list that it has a time for: `complained`, `bounced`, `delivered`,
  `failed`, `sent`, `suppressed`, `unsubscribed`, and `queued` when it has
  none. `failed` is before `sent` because Amazon SES can accept a message and
  reject it afterwards.
- Every address is stored trimmed and in lower case. A topic is lower case
  letters, digits and dashes, such as `newsletter`. Check constraints refuse
  any other form of either.
- `vendor` is `ses` and `vendorId` is the id Amazon SES gave the message. Both
  are null until the first notification about the message arrives.
- Removing a suppression deletes its row.
- An address with no row in `email.subscriptions` has never unsubscribed.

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

`SendOutcome` (`sent`, `duplicate`, `suppressed`, `unsubscribed`) is what
`send` returns and is not stored. `sent` means Elements' `email()` returned
for the message with no error.

## Tests

`elements test` runs the tests. No test calls Amazon: `email.live` is false in
the package's own `config.jsoc`, and a key pair made in the test signs the
SNS messages. `src/readme.test.ts` compiles and runs the marketing message
under "Emails".
