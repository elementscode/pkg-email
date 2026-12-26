![The sent email page: each email the app sent, with its recipient, subject, kind and state, such as delivered or bounced.](.github/email.png)

# @elements/email

A log of each email an app sent, a layout template for emails, a
suppression list of the addresses the app has stopped mailing, unsubscribe
links for marketing mail, and a webhook that records the deliveries, bounces
and complaints Amazon SES reports. Elements' own `email()` sends a message,
such as a password reset. With this package the app calls `send`, which
checks the suppression list and the unsubscribes, then calls `email()`.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/email
```

Or tell your agent to add `@elements/email` to your app.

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
  signingSecret: env!("EMAIL_SIGNING_SECRET"),
},
```

```text config/env/development.env
EMAIL_SIGNING_SECRET=development-only-email-signing-secret
```

`signingSecret` signs the token of every unsubscribe link. A deploy must set
`EMAIL_SIGNING_SECRET`, to a long random value, or the build fails. Every
other key has a working default: see Configuration.

### Setup

```ts setup/packages.ts
import config from "#config";
import * as auth from "@elements/auth";
import * as email from "@elements/email";
import { EmailAction } from "@elements/email/models";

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
});
```

`authorize` is required. This one allows both actions to a signed-in user
whose row in `auth.users` has the `owner` role. The package refuses a person
who is not signed in before it asks the hook.

An email is a template of the app with the `@email` build tag and its
content inside the package's `<Layout>`.

```ehtml app/emails/welcome/index.ehtml
import "#app/shared/styles/email.css";
import type { LayoutData } from "@elements/email/models";
import { Layout } from "@elements/email/emails/layout/template";

/** @email */
<html lang="en" (
  layout: LayoutData,
  name: string,
)>
  <head><title>Welcome</title></head>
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
such as a password reset. `userId` is optional and the other five fields are
required. Every other message is `MessageKind.Marketing` and also needs
`unsubscribeUrl`: see Emails.

### Routes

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
import "./style.css";
import type { MessagesData } from "@elements/email/pages/messages";
import { Messages } from "@elements/email/pages/messages/template";

<html lang="en" (data: MessagesData)>
  <head><title>{data.title}</title></head>
  <body>
    <Messages {data} />
  </body>
</html>
```

```css app/pages/email/messages/style.css
@import "#app/shared/styles/page.css";
```

No template takes `links`. The other two pages are written the same way, and
the router is mounted with one line:

| Route line | Import, data type and tag |
|---|---|
| `app.route("/email/suppressions", emailSuppressions)` | `pages/suppressions`, `SuppressionsData`, `<Suppressions {data} />` |
| `app.route("/email/unsubscribe/:token", emailUnsubscribe)` | `pages/unsubscribe`, `UnsubscribeData`, `<Unsubscribe {data} />`. A marketing message needs this page. A person opens it without signing in. |
| `app.route("/email/hooks/*", emailRouter)` | `import { router as emailRouter } from "@elements/email/router"`. Amazon SNS posts to `/email/hooks/sns` without a session. |

### Menu

| Path | Label | Icon |
|---|---|---|
| `/email/messages` | Sent Email | `mail` |
| `/email/suppressions` | Suppressed Addresses | `at-sign` |

### Hooks

A package that has an email to send calls a hook of its own, such as
`onResetRequested` of `@elements/auth-password`, and the app's function for
that hook calls `send`. The app's `@email` template `ResetEmail` takes
`layout`, `data` and `url`, and holds `<Layout data={layout}>` around that
package's `<ResetBody {data} {url} />`.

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
The optional hooks of this package are `onBounced`, `onComplained` and
`fetch`: see Hooks. `elements scaffold show services` describes an app with
`@elements/email`.

## Hooks

| Hook | Type | When it is called |
|---|---|---|
| `authorize` | `(action: EmailAction) => boolean \| Promise<boolean>` | Before the messages page or the suppressions page loads and before an `@rpc` function changes the suppression list. Only `true` allows the action. No hook is a `ForbiddenError`. A person who is not signed in is an `AuthError`, and the hook is not asked. An error the hook throws is thrown unchanged. |
| `onBounced` | `(event: BounceEvent) => unknown` | The first time a bounce of a message is reported. `event` has `address`, `kind`, `message` (null for a message this database does not hold) and `suppressed`. |
| `onComplained` | `(event: ComplaintEvent) => unknown` | The first time a recipient marks a message as spam. `event` has `address` and `message`. |
| `fetch` | `(url: string) => Promise<string>` | In place of the global `fetch` for Amazon's signing certificate and the address that confirms a subscription. A test passes one. |

The package adds a bounced or complaining address to the suppression list
itself. `onBounced` and `onComplained` run inside the `db.tx()` that records
the event: a hook that throws rolls back the record and the suppression, the
webhook answers 500, and Amazon SNS sends the notification again.

## Pages

| Folder | What `load` checks and reads |
|---|---|
| `pages/messages` | `EmailAction.ReadLog`. The queries `status`, `q` (a part of the address) and `page`. 50 rows to a page, the latest first. |
| `pages/suppressions` | `EmailAction.ReadLog`. `canManage` is whether `ManageSuppressions` is allowed. |
| `pages/unsubscribe` | The signed token in `req.params.token`, and no session. Routed for every method: a GET shows an Unsubscribe button and changes nothing, a POST unsubscribes the address, and a token that is not valid is answered 404. |

## Configuration

`configure(opts?: EmailOptions, hooks?: EmailHooks): void`. An option left as
`""` is the same as one left out. The SMTP host, user and password stay in
the app's `email` section.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `signingSecret` | `string \| null` | `null` | Required. Production needs a long random value. Changing it makes every unsubscribe link already sent stop working. |
| `fromAddress` | `string \| null` | `null` | `null` uses `email.from` of the app's config. |
| `fromName` | `string \| null` | `null` | The name shown with the from address. |
| `replyTo` | `string \| null` | `null` | `null` uses `email.replyTo` of the app's config. |
| `configurationSet` | `string \| null` | `null` | The Amazon SES configuration set that publishes events to the SNS topic. Production needs it. |
| `snsTopicArn` | `string \| null` | `null` | The ARN of the Amazon SNS topic. The webhook refuses every notification while this is not set. Production needs it. |
| `brandName` | `string` | `""` | The name in the layout's header and footer. |
| `logoUrl` | `string \| null` | `null` | A logo for the layout's header. |
| `logoWidth` | `number` | `140` | Pixels. |
| `accentColor` | `string` | `"#2563eb"` | Six hex digits after a `#`. Any other form throws. |
| `postalAddress` | `string \| null` | `null` | Shown in the layout's footer. |
| `topics` | `Record<string, string>` | `{}` | The name the unsubscribe page shows for each topic key. |

## Emails

`<Layout>` has the slots `header` (the logo or brand name when empty),
default (the content) and `footer` (the brand name and postal address when
empty). The unsubscribe link of a marketing message is drawn under the
`footer` slot. `layoutData(unsubscribeUrl?)` returns the `data` of
`<Layout>` from the options.

`send(message: OutgoingMessage)` returns `{ outcome, message }`, where
`message` is the row.

| Field | Type | Meaning |
|---|---|---|
| `to` | `string` | One address with no name: at most 254 characters, one `@`, and no space, comma, semicolon, colon, bracket, quote or control character. Send once for each person. |
| `subject` | `string` | One line. |
| `body` | `EmailBody` | An instance of an email template of the app. |
| `kind` | `MessageKind`, or `"transactional"` or `"marketing"` | Why the message is sent. |
| `topic` | `string`, optional | A key the sender defines, such as `newsletter`: lower case letters, digits and dashes. A person can unsubscribe from one topic. |
| `unsubscribeUrl` | `string`, required for a marketing message | It starts with `http://` or `https://`, is 2,000 characters at most, and has no space, comma or angle bracket. `send` puts it in the `List-Unsubscribe` header (RFC 8058). A marketing message without one throws a `ValidationError` and nothing is recorded. |
| `userId` | `string`, optional | The id of the app's user, a UUID. |
| `idempotencyKey` | `string` | The sender's key for this message. A second `send` with the same key sends nothing. |

| `outcome` | Meaning |
|---|---|
| `SendOutcome.Sent` | `email()` returned with no error. Recorded as `sent`. |
| `SendOutcome.Duplicate` | A message with the same key was recorded before. `message` is that row. |
| `SendOutcome.Suppressed` | The address is on the suppression list. Recorded as `suppressed`. |
| `SendOutcome.Unsubscribed` | A marketing message to an address that has unsubscribed from its topic or from all marketing mail. Recorded as `unsubscribed`. |

`email()` is called only for `Sent`. When `email()` throws, `send` records
the message as `failed` and throws the error again. A second `send` with
the same key tries again: `send` schedules no retry.

`send` calls `email()` before it returns, so a message sent inside a
`db.tx()` that rolls back afterwards has gone out. To send only after a
transaction commits, schedule a job inside the transaction and call `send`
in the job's `run()`.

In development a new app sets `email.live` to `false`: Elements sends no
email, `elements logs -service job` prints each one, and `send` records the
message as `sent`. With an SMTP provider other than Amazon SES, `send` works
and the delivery, bounce and complaint times stay null.

The app builds the unsubscribe link of a marketing message and passes the
same link to `layoutData`. A null topic is a link to all marketing mail.
`reader` has `id`, `email` and `name`, and `issue` has `id` and `subject`.

```ts app/shared/newsletter.ts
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

## API

Imported from `@elements/email`. Each has the `@server` build tag unless it
is marked `@rpc`.

| Function | Result | Access |
|---|---|---|
| `findMessage(id)`, `findMessageByKey(idempotencyKey)` | One message, or null. | the caller authorizes |
| `listMessages(filter?): MessagePage` | `{ messages, total, page, pages }`. The filter is `{ status?, address?, page? }`. | the caller authorizes |
| `isSuppressed(address): boolean`, `findSuppression(address)` | Whether an address is on the suppression list, and its row. | the caller authorizes |
| `suppress(address, reason?, messageId?)` | Adds an address. Returns the row and whether it was added now. | the caller authorizes |
| `unsuppress(id): Suppression` | Deletes a suppression's row and returns it. | the caller authorizes |
| `listSuppressions(filter?): SuppressionPage` | One page, the latest first. The filter is `{ address?, page? }`. | the caller authorizes |
| `isSubscribed(address, topic?): boolean` | Whether marketing mail of the topic may be sent to the address. An address with no row has never unsubscribed. | the caller authorizes |
| `unsubscribe({ address, topic }): Subscription` | Unsubscribes from a topic, or from all marketing mail with a null topic. | the caller authorizes |
| `resubscribe({ address, topic }): Subscription` | Subscribes again. With a topic, the answer for all marketing mail is set to subscribed too. | the caller authorizes |
| `signToken({ address, topic }): string`, `readToken(token)` | The signed token of an unsubscribe link, and the address and topic of a token (null when it is not valid). | the caller authorizes |
| `receiveNotification(body): WebhookOutcome`, `verifySnsMessage(message): boolean`, `handleEvent(event): void` | The steps of the webhook route: read the request's bytes, check the SNS signature and topic, and record one Amazon SES event. | the caller authorizes |
| `addSuppression(address): Suppression`, `removeSuppression(id): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. | checks access itself |
| `unsubscribeWithToken(token, all?): Subscription`, `resubscribeWithToken(token): Subscription` | `@rpc`. The signed token is the permission. | checks access itself |

## Webhooks

`@elements/email/router` has one route, `POST /sns`, relative to the path the
app mounts the router at. The route answers 403 unless the body is an SNS
message for the topic in `snsTopicArn`, signed by a certificate at
`https://sns.<region>.amazonaws.com/SimpleNotificationService-<hex digits>.pem`
for the region in the topic's ARN, an address with no query. The route reads
a body of 1 MB at most. The package keeps the newest four certificates. It
confirms a `SubscriptionConfirmation`. A `Notification` holds one Amazon SES
event:

| Event | Recorded |
|---|---|
| Delivery | `deliveredAt`. |
| Bounce, `Permanent` | `bouncedAt`, `bounceKind` `permanent`, the recipient server's answer in `error`. The address is suppressed with the reason `bounce`. `onBounced` is called. |
| Bounce, `Transient` or `Undetermined` | `bouncedAt` and `bounceKind`. The address is not suppressed. `onBounced` is called with `suppressed` false. |
| Complaint | `complainedAt`. The address is suppressed with the reason `complaint`. `onComplained` is called. |
| Reject | `failedAt` and the reason in `error`. |
| Send, Open, Click, Rendering Failure, DeliveryDelay, Subscription | Nothing. |

An event type Amazon SES does not document is answered 500. A permanent
bounce or a complaint about a message this database does not hold still
suppresses the address. A notification delivered twice changes nothing the
second time and calls no hook: an address a person took off the suppression
list stays off it when the same bounce arrives again.

`elements man deploy/email` sets up sending. The events need three more
steps in the AWS console, in the same AWS region:

1. In Amazon SNS, create a Standard topic. Its ARN is `snsTopicArn`.
2. In Amazon SES, create a configuration set with an event destination of
   the type Amazon SNS for Deliveries, Bounces, Complaints and Rejects, and
   choose the topic. The set's name is `configurationSet`.
3. Deploy the app, then create a subscription of the topic with the protocol
   HTTPS and the address `https://<domain>/email/hooks/sns`, with raw
   message delivery off.

Amazon's test addresses check each event: `success`, `bounce` and
`complaint` at `simulator.amazonses.com`.

## Permissions

| `EmailAction` | Functions that pass it |
|---|---|
| `ReadLog` | The `load` of the messages page and of the suppressions page. |
| `ManageSuppressions` | `addSuppression` and `removeSuppression`. |

## Tables

Schema `email`. Each table has `id`, `createdAt` and `updatedAt`. Every
address is stored trimmed and in lower case. The body of a message is not
stored.

| Table | Columns |
|---|---|
| `email.messages` | `address`, `userId` (null for none, no foreign key), `subject`, `kind`, `topic` (null for none), `idempotencyKey` (unique), `sentAt`, `deliveredAt`, `bouncedAt`, `complainedAt`, `failedAt`, `suppressedAt`, `unsubscribedAt`, `status` (generated), `bounceKind` (null unless bounced), `error`, `vendor` (`ses`), `vendorId` |
| `email.suppressions` | `address` (unique), `reason`, `messageId` (`on delete set null`), `suppressedAt` |
| `email.notifications` | `vendor` (`ses`), `vendorId` (the id Amazon SNS gave a notification, unique). One row for each bounce or complaint about a message this database does not hold. |
| `email.subscriptions` | `address`, `topic` (null for all marketing mail), `status`, `changedAt`. One row for each address and topic. |

Postgres computes `status` from the times. A message has the first state in
this list that it has a time for: `complained`, `bounced`, `delivered`,
`failed`, `sent`, `suppressed`, `unsubscribed`, and `queued` when it has
none. `vendor` and `vendorId` are null until the first notification about
the message arrives.

## Values

Each column with a list of values has a TypeScript enum with the same values,
exported from `@elements/email` and `@elements/email/models`. `SendOutcome`
(`sent`, `duplicate`, `suppressed`, `unsubscribed`) is not stored.

| Column | TypeScript enum | Values |
|---|---|---|
| `messages.kind` | `MessageKind` | `transactional`, `marketing` |
| `messages.status` | `MessageStatus` | `queued`, `sent`, `delivered`, `bounced`, `complained`, `failed`, `suppressed`, `unsubscribed` |
| `messages.bounceKind` | `BounceKind` | `permanent`, `transient`, `undetermined` |
| `suppressions.reason` | `SuppressionReason` | `bounce`, `complaint`, `manual` |
| `subscriptions.status` | `SubscriptionStatus` | `subscribed`, `unsubscribed` |

## Tests

`elements test` runs the tests. No test calls Amazon.
