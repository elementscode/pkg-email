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

The examples are copied from the scaffold `apps/services`, except where
a line says otherwise. `apps/services` also installs `@elements/auth` and
`@elements/auth-password`, whose reset email is the example of sending.

### Install

```bash Terminal
elements install @elements/email
```

### Config Keys

The package reads one section of the app's `config.jsoc`. The section is
named `mail`, because Elements reads its SMTP settings from the `email`
section.

```jsoc config.jsoc
mail: {
  signingSecret: env("EMAIL_SIGNING_SECRET", ""),
  configurationSet: env("SES_CONFIGURATION_SET", ""),
  snsTopicArn: env("SES_SNS_TOPIC_ARN", ""),
  fromAddress: "accounts@services.test",
  fromName: "Services",
  brandName: "Services",
  accentColor: "#017976",
  postalAddress: "100 Main Street, Portland, OR 97205",
},
```

`signingSecret` signs the token of every unsubscribe link and needs a value in every
environment, development included: `configure` throws `NoSigningSecretError`
without one. Set `EMAIL_SIGNING_SECRET` in `config/env/development.env` to any
value, and in `config/env/production.env` to a long random value that you
generate and keep.

`configurationSet` and `snsTopicArn` work in development with no value. With
the app's `email.live` false, Elements writes each message to the server log
and Amazon SES is not called. In production, `SES_CONFIGURATION_SET` is the
name of the Amazon SES configuration set and `SES_SNS_TOPIC_ARN` is the ARN
of the Amazon SNS topic, both from the AWS console. "Amazon SES" on this page
has the steps.

No key holds a path or the app's address. The app's `index.ts` decides where
the three pages and the webhook are, and the app builds each unsubscribe
link itself, from `getAppUrl()`, its own route and the token `signToken`
returns. "Emails" on this page has the code.

### Setup

The call goes in `setup/packages.ts`, which the web server, the job worker
and tests all run.

```ts setup/packages.ts
import config from "#config";
import * as email from "@elements/email";
import { authorizeEmail } from "#app/shared/guard";

email.configure(config.mail, {
  authorize: authorizeEmail,
});
```

### Routes

The package has three pages and one router. The messages page and the
suppressions page are for staff. Each is a page of the app, which holds
`<html>` and the app's layout. This is the messages page of `apps/services`,
which names the page "Email Log" in its menu and sets `title` to match.
`shellFor`, `Shell`, `SiteLayout` and the favicon are files of that scaffold. The
suppressions page is written the same way with `pages/suppressions`,
`SuppressionsData` and `<Suppressions {data} />`.

```ts app/pages/email/messages/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/email/pages/messages";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    data: { ...load(req, res), title: "Email Log" },
  });
}
```

```ehtml app/pages/email/messages/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { MessagesData } from "@elements/email/pages/messages";
import { Messages } from "@elements/email/pages/messages/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-email-messages" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  data: MessagesData,
)>
  <head>
    <title>{data.title}</title>
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="email-log">
      <Messages {data} />
    </SiteLayout>
  </body>
</html>
```

The unsubscribe page is open to anyone who has a link, in the layout of the
public site. `currentViewer`, `Viewer`, `NOBODY` and `PublicLayout` are files
of `apps/services`.

```ts app/pages/email/unsubscribe/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/email/pages/unsubscribe";
import { currentViewer } from "#app/shared/viewer";
import html from "./template";

/*
 * The page an unsubscribe link opens. It needs no signed-in user: the signed
 * token in the link is the permission. A GET shows the address and a
 * button, and a POST from a mail program unsubscribes the address.
 */
export default function route(req: Request, res: Response) {
  return new html({
    viewer: currentViewer(),
    data: load(req, res),
  });
}
```

```ehtml app/pages/email/unsubscribe/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { UnsubscribeData } from "@elements/email/pages/unsubscribe";
import { Unsubscribe } from "@elements/email/pages/unsubscribe/template";
import { PublicLayout } from "#app/shared/templates/public-layout";
import { NOBODY, Viewer } from "#app/shared/viewer";

<html lang="en" class="page-email-unsubscribe" (
  viewer: Viewer = NOBODY,
  data: UnsubscribeData,
)>
  <head>
    <title>{data.title} | Services</title>
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <PublicLayout {viewer}>
      <div class="page-shell">
        <Unsubscribe {data} />
      </div>
    </PublicLayout>
  </body>
</html>
```

None of the three templates takes `links`, because no page links to another
page: a filter and a page link are queries on the page the browser is on.

The routes go in `index.ts`, at paths the app chooses. The router's one
route, `POST /sns`, is relative to the path the app mounts it at, so here
Amazon SNS posts to `/email/hooks/sns`. The unsubscribe page is routed
outside `/b`, because a person opens it without signing in, and its route
ends in `:token`. The app's middleware lets `/email/hooks/sns` and every
path under `/email/unsubscribe/` through without a session.

```ts index.ts
import { router as emailRouter } from "@elements/email/router";
import emailMessages from "#app/pages/email/messages";
import emailSuppressions from "#app/pages/email/suppressions";
import emailUnsubscribe from "#app/pages/email/unsubscribe";

app.route("/email/unsubscribe/:token", emailUnsubscribe);
app.route("/email/hooks/*", emailRouter);
app.route("/b/email/messages", emailMessages);
app.route("/b/email/suppressions", emailSuppressions);
```

### Menu

The menu entries, in the form of the menu list in
`app/shared/templates/site-layout/index.ehtml`. The unsubscribe page has no
menu entry.

```ts app/shared/templates/site-layout/index.ehtml
{ page: "email-log", label: "Email Log", href: "/b/email/messages", icon: "mail", audience: "owner" },
{ page: "suppressions", label: "Suppressed Addresses", href: "/b/email/suppressions", icon: "at-sign", audience: "owner" },
```

### Hooks

`authorize` decides who may read the log and change the suppression list. The
package allows an action only when the hook returns `true`. The app keeps one
list of roles for each action and checks it with `requireRoles` of
`@elements/auth`, which throws when nobody is signed in or a role is missing.
`OWNER` is `["staff", "owner"]`.

```ts app/shared/guard.ts
import * as auth from "@elements/auth";
import { EmailAction } from "@elements/email/models";
import { OWNER } from "./access";

const EMAIL: Record<EmailAction, string[]> = {
  [EmailAction.ReadLog]: OWNER,
  [EmailAction.ManageSuppressions]: OWNER,
};

/** @server */
export function authorizeEmail(action: EmailAction): boolean {
  auth.requireRoles(EMAIL[action]);

  return true;
}
```

Another package sends no mail itself. It reports that an email is due through
a hook, and the app's hook sends the app's own `@email` template with `send`.
`apps/services` sends the reset email of `@elements/auth-password` from that
package's `onResetRequested` hook. The template puts the package's
`<ResetBody>` inside this package's `<Layout>`:

```ehtml app/emails/reset/index.ehtml
import "./style.css";
import type { ResetEmailData } from "@elements/auth-password/models";
import { ResetBody } from "@elements/auth-password/emails/reset/template";
import type { LayoutData } from "@elements/email/models";
import { Layout } from "@elements/email/emails/layout/template";

/**
 * The email with a link to choose a new password: the password package's
 * body inside the email package's layout. setup/packages.ts sends it from
 * the onResetRequested hook.
 *
 * @email
 */
<html lang="en" (
  layout: LayoutData,
  data: ResetEmailData,
)>
  <head>
    <title>{data.subject}</title>
  </head>
  <body class="email reset">
    <Layout data={layout}>
      <ResetBody {data} />
    </Layout>
  </body>
</html>
```

```css app/emails/reset/style.css
@import "#app/shared/styles/email.css";
```

```ts setup/packages.ts
import * as authPassword from "@elements/auth-password";
import type { AuthPasswordOptions } from "@elements/auth-password";
import { MessageKind } from "@elements/email/models";
import ResetEmail from "#app/emails/reset";

authPassword.configure(config.authPassword as AuthPasswordOptions, {
  onResetRequested: (data) => {
    email.send({
      to: data.to,
      subject: data.subject,
      body: new ResetEmail({ layout: email.layoutData(), data }),
      kind: MessageKind.Transactional,
      userId: data.userId,
      idempotencyKey: `password-reset:${data.resetId}`,
    });
  },
});
```

`onBounced` is called the first time a bounce of a message is reported, and
`onComplained` the first time a recipient marks a message as spam. The
package adds the address to the suppression list itself, so an app passes
these hooks only to keep its own record of the event, such as a line in its
log. No scaffold passes them. This
example is compiled and run by the package's test `src/readme.test.ts`, which
passes a hook that allows every action where the app passes `authorizeEmail`:

```ts setup/packages.ts
email.configure(config.mail, {
  authorize: authorizeEmail,

  onBounced: (event) => {
    if (event.suppressed) {
      console.log(`${event.address} bounced, and no more mail is sent to it`);
    }
  },

  onComplained: (event) => {
    console.log(`${event.address} marked a message as spam`);
  },
});
```

## Overview

Elements sends mail itself. The package calls Elements for each of these and
has no mail transport of its own:

- `email()` in `@elements/app` sends one message over SMTP, with any headers
  the caller gives. `elements man deploy/email` connects the app to Amazon SES
  over SMTP, so a message this package sends goes to Amazon SES with the SMTP
  settings of the app's `email` config. The package makes no HTTP call to
  Amazon SES and holds no AWS key.
- With the app's `email.live` false, Elements writes each message to the
  server log in place of sending it. The package calls `email()` the same way
  for either value and records the message as `sent`.
- An `.ehtml` template with the `@email` build tag on its `<html>` is an
  email template. The build puts its CSS in one `<style>` tag and makes its
  links absolute. The app writes these templates. The package's layout is a
  named template that an app's email template uses inside its `<body>`.
- `@elements/ui/email` is the baseline stylesheet for email. The app's email
  template imports it, as a scaffolded app's `app/shared/styles/email.css`
  does. The layout's stylesheet imports nothing.

The package adds what Elements does not have: the idempotency key, the
suppression list, unsubscribes with signed links and the `List-Unsubscribe`
headers, the webhook that reads Amazon's delivery, bounce and complaint
notifications, the layout, and three pages.

The package also keeps a row for each message in `email.messages`, because a
bounce or a complaint is recorded against the message it is about. Elements
will record every `email()` itself, and this log and its page will move into
Elements then. Nothing new is built on `email.messages`.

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
and stays small.

`createdAt` of a message is the time `send` was called for it. Each other time
is null until the message reaches that state. `status` is not written:
Postgres computes it from the times, so the two cannot disagree. A message has
the first state in this list that it has a time for: `complained`, `bounced`,
`delivered`, `failed`, `sent`, `suppressed`, `unsubscribed`, and `queued` when
it has none. `send` writes one of the times in the transaction that inserts
the row, so no committed row is `queued`. `failed` is before `sent` because
Amazon SES can accept a message and reject it afterwards. That message has a
`sentAt` and a `failedAt`, its state is `failed`, and `error` holds the reason
Amazon SES gave. A second `send` with its key does not send it again.

Every address is stored trimmed and in lower case, and check constraints
refuse any other form. A topic is lower case letters, digits and dashes, such
as `newsletter`, and a check constraint refuses any other form.

`vendor` is `ses` and `vendorId` is the id Amazon SES gave the message. Both
are null until the first notification about the message arrives, because
Elements' `email()` does not return the id the SMTP server answers with. Each
message is matched to its notifications by a message tag instead (see
"Webhooks").

`email.messages.userId` is the id of the app's user, such as
`auth.users.id`. The app fills the column. The column has no foreign key,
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

`SendOutcome` (`sent`, `duplicate`, `suppressed`, `unsubscribed`) is what
`send` returns and is not stored. `EmailAction` (`ReadLog`,
`ManageSuppressions`) is what the `authorize` hook is given.

A `transactional` message is one the person caused by an action in the app:
a password reset they asked for, a receipt for a payment they made. It is sent
whatever the person has unsubscribed from.
Every other message is `marketing`. A marketing message has an unsubscribe
link and is not sent to an address that has unsubscribed.

`sent` means Elements' `email()` returned for the message with no error.

## Configuration

Call `configure` once, in the app's `setup/packages.ts`. The web server, each
job worker and each test worker run that file, so a job that sends a message
has the same options as a request that sends one. "Integration" at the top of
this page has the call and the section of `config.jsoc`.

The options are a section of the app's `config.jsoc`. The section is not named
`email`, because that name is the block Elements reads its SMTP settings from.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `fromAddress` | `string \| null` | `null` | The address mail is from. `null` uses `email.from` of the app's config. |
| `fromName` | `string \| null` | `null` | The name shown with the from address. |
| `replyTo` | `string \| null` | `null` | The address a reply goes to. `null` uses `email.replyTo` of the app's config. |
| `configurationSet` | `string \| null` | `null` | The name of the Amazon SES configuration set that publishes events to the SNS topic. |
| `snsTopicArn` | `string \| null` | `null` | The ARN of the Amazon SNS topic. The webhook refuses every notification from another topic, and refuses all of them while this is not set. |
| `signingSecret` | `string \| null` | `null` | The secret that signs the token of an unsubscribe link. Required: `configure` throws `NoSigningSecretError` without one. |
| `brandName` | `string` | `""` | The name in the header and the footer of the layout. |
| `logoUrl` | `string \| null` | `null` | The address of a logo for the layout's header. `null` shows the brand name as text. |
| `logoWidth` | `number` | `140` | The width of the logo in pixels. |
| `accentColor` | `string` | `"#2563eb"` | The color of the rule under the layout's header: six hex digits after a `#`. Any other form throws. |
| `postalAddress` | `string \| null` | `null` | The company's postal address, shown in the footer of the layout. |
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
| `fetch` | `(url: string) => Promise<string>` | In place of the global `fetch` for Amazon's signing certificate and the address that confirms a subscription. A test passes one. |

`onBounced` and `onComplained` run inside the `db.tx()` that records the
event. A hook that throws rolls back the record and the suppression, the
webhook answers 500, and Amazon SNS sends the notification again.

## Permissions

The `authorize` hook is given one member of `EmailAction`.

| `EmailAction` | Guards |
|---|---|
| `ReadLog` | The `load` of the messages page and of the suppressions page. |
| `ManageSuppressions` | `addSuppression` and `removeSuppression`. |

The unsubscribe page and its two functions call no `authorize`. The signed
token in the link is the permission.

## API

Exported from `@elements/email`. Each has the `@server` build tag unless it is
marked `@rpc`.

| Function | What it does |
|---|---|
| `configure(opts?, hooks?): void` | Sets the options and hooks. |
| `send(message): SendResult` | Checks the suppression list and the unsubscribes, calls Elements' `email()`, and records the message. |
| `layoutData(unsubscribeUrl?: string \| null): LayoutData` | What the layout template is passed as `data`. With the unsubscribe link the app built for a marketing message, the layout's footer has that link. With none, it has no unsubscribe link. |
| `findMessage(id)`, `findMessageByKey(idempotencyKey)` | One message, or null. |
| `listMessages(filter?): MessagePage` | One page of the log, with the count of all that match. |
| `isSuppressed(address): boolean`, `findSuppression(address)` | Whether an address is on the suppression list, and its row. |
| `suppress(address, reason?, messageId?)` | Adds an address. Returns the row and whether it was added now. |
| `unsuppress(id): Suppression` | Removes a suppression by deleting its row, and returns the row. |
| `listSuppressions(filter?): SuppressionPage` | One page of the list, the latest first, with the count of all that match. The filter has `address` and `page`. |
| `isSubscribed(address, topic?): boolean` | Whether marketing mail of the topic may be sent to the address. |
| `unsubscribe({ address, topic }): Subscription` | Unsubscribes from a topic, or from all marketing mail with a null topic. |
| `resubscribe({ address, topic }): Subscription` | Subscribes again. With a topic, the answer for all marketing mail is set to subscribed too. |
| `signToken({ address, topic }): string`, `readToken(token)` | The signed token of an unsubscribe link, and the address and topic of a token (null when it is not valid). The app joins the token to `getAppUrl()` and the path it routes the unsubscribe page at. The package builds no link. |
| `receiveNotification(body): WebhookOutcome` | What the webhook route calls with the request's bytes. |
| `verifySnsMessage(message): boolean` | Whether Amazon SNS signed a message for the configured topic. |
| `handleEvent(event): void` | Records one verified Amazon SES event. |
| `addSuppression(address): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `removeSuppression(id): Suppression` | `@rpc`. `EmailAction.ManageSuppressions`. |
| `unsubscribeWithToken(token, all?): Subscription` | `@rpc`. The token is the permission. |
| `resubscribeWithToken(token): Subscription` | `@rpc`. The token is the permission. |

## Sending

`send` takes the place of Elements' `email()` in the app's code. Its `body` is
an instance of one of the app's email templates, the same value `email()`
takes.

"Integration" at the top of this page has a call of `send` with each field,
and "Emails" below has a marketing message.

| Field | Type | Meaning |
|---|---|---|
| `to` | `string` | One address with no name. Send once for each person, so each has a row. |
| `subject` | `string` | One line. |
| `body` | `EmailBody` | An instance of an email template of the app. `send` passes it to `email()` unchanged. |
| `kind` | `MessageKind`, or `"transactional"` or `"marketing"` | Why the message is sent. |
| `topic` | `string`, optional | A key the sender defines, in lower case letters, digits and dashes, such as `newsletter`. A person can unsubscribe from one topic. |
| `unsubscribeUrl` | `string`, required for a marketing message | The whole address of the app's unsubscribe page for this address and topic, which the app builds: `getAppUrl()`, the path it routes the unsubscribe page at, and `signToken({ address, topic })`. `send` puts it in the `List-Unsubscribe` header. A marketing message with none, or with one that does not start with `http://` or `https://`, throws a `ValidationError` and nothing is recorded. |
| `userId` | `string`, optional | The id of the app's user. |
| `idempotencyKey` | `string` | The sender's key for this message. A job that runs twice calls `send` with the same key, and the second call sends nothing. |

`send` returns `{ outcome, message }`, where `message` is the row.

| `outcome` | What happened |
|---|---|
| `SendOutcome.Sent` | `email()` was called with the message and returned. The message is recorded as `sent`. |
| `SendOutcome.Duplicate` | A message with the same key was recorded before. `message` is that row. `email()` is not called. |
| `SendOutcome.Suppressed` | The address is on the suppression list. The message is recorded as `suppressed`. `email()` is not called. |
| `SendOutcome.Unsubscribed` | A marketing message to an address that has unsubscribed from its topic or from all marketing mail. The message is recorded as `unsubscribed`. `email()` is not called. |

When `email()` throws, because the mail server refuses the message or cannot
be reached, `send` records the message as `failed` with the error's text and
throws the error again. A second `send` with the same key then tries again:
the one row whose key is sent twice is a `failed` row that the mail server
never accepted. `send` locks the message's row in one transaction from the
insert to the write of how the send went, so two calls with one key call
`email()` once.

`send` calls `email()` before it returns, and `email()` gives the message to
the mail server when it is called (`elements man email`). A message sent
inside a `db.tx()` that rolls back afterwards has gone out. To send only
after a transaction commits, schedule a job inside the transaction and call
`send` in the job's `run()`, as `elements man email` shows for a send that
waits for a commit. The job's retries call `send` with the same
`idempotencyKey`.

Every message has two Amazon SES headers: `X-SES-MESSAGE-TAGS` with the id of
its row, and `X-SES-CONFIGURATION-SET` when `configurationSet` is set. A
marketing message also has `List-Unsubscribe` with its `unsubscribeUrl` and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), so a mail
program shows its own unsubscribe button.

## Emails

A feature package does not import this package and sends no mail. It exports
the content of each of its emails as a named template with no `<html>`, such
as `ResetBody` of `@elements/auth-password`, and the type of that template's
data. It reports that an email is due through a hook, such as
`onResetRequested(data)`. The app writes the email template, which puts the feature package's
body inside this package's layout, and the app's hook sends the email.
"Integration" at the top of this page has the template and the hook that
`apps/services` writes for the reset email of `@elements/auth-password`,
which is a transactional message.

A marketing message names its kind, its topic and its unsubscribe link. The
app builds the link: `getAppUrl()`, the path its `index.ts` routes the
unsubscribe page at, and the token `signToken` makes for the address and
the topic. A null topic is a link to all marketing mail. No scaffold sends a
marketing message. This example is compiled and run by the package's test
`src/readme.test.ts`. `NewsletterEmail` is an email template of the app with
the attributes `layout` and `name`, and `Reader` and `Issue` are types of
the app.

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

`send` puts the link in the `List-Unsubscribe` header, and `layoutData` is
given the same link, so the layout's footer has it. `layoutData()` with no
argument is the layout of a transactional message, which has no unsubscribe
link. The path in `unsubscribeUrl` is the route of the unsubscribe page in
the app's `index.ts`, with the token in place of `:token`.

A package that keeps its own list of readers needs no check of its own for
unsubscribes or bounces: `send` returns `SendOutcome.Unsubscribed` or
`SendOutcome.Suppressed` for a reader who gets no mail.

To look at an email in a browser before any is sent, return the template from
a route on a local machine, as `elements man email` shows under "Previewing
an Email in the Browser". This is the preview of the reset email in
`apps/services`:

```ts app/dev/emails.ts
import { Request } from "@elements/app";
import * as email from "@elements/email";
import ResetEmail from "#app/emails/reset";

export function reset(req: Request) {
  return new ResetEmail({
    layout: email.layoutData(),
    data: {
      to: "ada@example.com",
      name: "Ada Example",
      subject: "Reset your password",
      url: "/account/reset/sample",
      minutes: 60,
      userId: "0195f3a0-0000-7000-8000-000000000002",
      resetId: "0195f3a0-0000-7000-8000-000000000003",
    },
  });
}
```

```ts index.ts
import { App, isDeployMachine } from "@elements/app";
import * as emails from "#app/dev/emails";

if (!isDeployMachine()) {
  app.route("/dev/emails/reset", emails.reset);
}
```

## Layout

`@elements/email/emails/layout/template` exports `<Layout>`, a named template
with no `<html>`. An app's email template puts it inside `<body class="email">`
and passes it `data`, which is what `layoutData()` returns: the brand name,
the logo, the accent color and the postal address from the options, and the
unsubscribe link of a marketing message.

| Slot | What the layout shows when the slot is empty |
|---|---|
| `header` | The logo, or the brand name as text when `logoUrl` is null, over a rule in the accent color. |
| default | The content of the message. An app puts a feature package's body template here, or its own markup. |
| `footer` | The brand name and the postal address. |

The unsubscribe link of a marketing message is drawn under the `footer` slot,
so an app that fills the slot keeps the link.

The layout is one column 560 pixels wide at most, with one table for the
header. Its CSS uses fixed pixel and hex values and no media query. Each text
color is set together with the background it is read on, so a mail program
that changes colors for its dark mode changes both. The logo has a width and
the brand name as its alt text, so the header reads the same with images off.

The layout takes no HTML string, and Elements makes the text part of each
message from the template's HTML. The color of links and buttons in the
content is set by the app's email stylesheet. `accentColor` colors only the
header's rule, because a named template adds no rule to the `<style>` of the
email it is used in.

## Webhooks

`@elements/email/router` has one route, `POST /sns`, which Amazon SNS posts
to. The route is relative to the path the app mounts the router at, and the
address to subscribe to the SNS topic is the app's URL, that path and
`/sns`. "Routes" in "Integration" shows the line that mounts the router.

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
| `pages/messages` | `<Messages>` | `MessagesData` | `/email/messages` | `EmailAction.ReadLog`. Reads `status`, `q` and `page` from the query. |
| `pages/suppressions` | `<Suppressions>` | `SuppressionsData` | `/email/suppressions` | `EmailAction.ReadLog`. `canManage` is whether `ManageSuppressions` is allowed. |
| `pages/unsubscribe` | `<Unsubscribe>` | `UnsubscribeData` | `/email/unsubscribe/:token` | The signed token. No session. |

The paths in the table are examples: the app chooses each path, and the
unsubscribe page's route ends in `:token`. No template takes `links`,
because no page links to another page. The filter and the page links of a
list are queries on the page the browser is on (`?status=sent&q=ada&page=2`),
and after an address is added the suppressions page opens the path the
browser is on again with no query.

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

"Integration" at the top of this page has the app's page for the messages
page and for the unsubscribe page, and the routes.

## Amazon SES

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

`elements test` runs the tests. No test calls Amazon. `email.live` is false in
the package's own `config.jsoc`, so Elements writes each message to the log in
place of sending it, and a key pair made in the test stands in for Amazon's
SNS signing certificate. `src/testing/` holds two email templates the tests
send. No export names them.

- `src/test.ts`: `send` and each outcome, the idempotency key, a send that
  fails and is tried again, the headers, the layout and its slots, each
  Amazon SES event, the webhook, the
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
- `src/readme.test.ts`: the two examples on this page that no scaffold
  has, the `configure` call with `onBounced` and `onComplained` and the
  marketing message.
