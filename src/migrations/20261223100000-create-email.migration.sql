-- create email
--
-- A record of every message an app sends, the addresses mail must not go to,
-- and who has unsubscribed from what. The subject of a message is kept and
-- its body is not. vendor is the name of the mail service, 'ses' for Amazon
-- SES, and vendorId is the message's id there.
--
-- Every statement can run twice without error, and names only the email
-- schema.

create schema if not exists email;

create or replace function email.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

-- One row per message to one address. createdAt is when it was queued.
create table if not exists email.messages (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The recipient, in lower case.
  address text not null check (address <> '' and address = lower(address)),

  -- The id of the app's user the message is for, such as identity.users.id.
  -- The app fills it. It has no foreign key, because the users table
  -- belongs to another package. null for a message to no user.
  userId uuid,
  subject text not null check (subject <> ''),

  -- Why a message is sent.
  --
  --   transactional  an answer to something the person did: a password reset,
  --                  a receipt. It is sent whatever the person has unsubscribed from.
  --   marketing      everything else. It carries an unsubscribe link and is
  --                  not sent to an address that has unsubscribed.
  --
  -- The list is the values of MessageKind in src/models.ts.
  kind text not null constraint messagesKindCheck check (
    kind in ('transactional', 'marketing')
  ),

  -- A short key the sender defines, such as 'newsletter'. null for none.
  topic text check (topic <> ''),

  -- The sender's key for this message. A second send with the same key
  -- returns this row and sends nothing.
  idempotencyKey text not null check (idempotencyKey <> ''),

  -- When the message reached each state. null for a state it never reached.
  sentAt timestamptz,
  deliveredAt timestamptz,
  bouncedAt timestamptz,
  complainedAt timestamptz,
  failedAt timestamptz,
  suppressedAt timestamptz,
  unsubscribedAt timestamptz,

  -- The state is not written. It is the furthest state the message has a
  -- time for, so it cannot disagree with the times. failedAt is tested
  -- before sentAt, because the mail service can accept a message and reject
  -- it afterwards: the message then has both times and it failed. A send
  -- that succeeds after a failure sets failedAt to null.
  --
  --   queued         it is recorded and a job will send it
  --   sent           Elements took it to send. With the app's email.live false,
  --                  Elements wrote it to the server log in place of sending it.
  --   delivered      the recipient's mail server accepted it
  --   bounced        the recipient's mail server refused it
  --   complained     the recipient marked it as spam
  --   failed         the mail service refused it or could not be reached
  --   suppressed     it was not sent, because the address is on the suppression list
  --   unsubscribed   it was not sent, because the address has unsubscribed
  --
  -- The list is the values of MessageStatus in src/models.ts.
  status text not null generated always as (
    case
      when complainedAt is not null then 'complained'
      when bouncedAt is not null then 'bounced'
      when deliveredAt is not null then 'delivered'
      when failedAt is not null then 'failed'
      when sentAt is not null then 'sent'
      when suppressedAt is not null then 'suppressed'
      when unsubscribedAt is not null then 'unsubscribed'
      else 'queued'
    end
  ) stored constraint messagesStatusCheck check (
    status in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'suppressed', 'unsubscribed')
  ),

  -- The kind of bounce, in this package's own words. null unless the
  -- message bounced.
  --
  --   permanent     the address does not exist or refuses all mail
  --   transient     the mailbox is full or the server was busy
  --   undetermined  the mail service could not tell
  --
  -- The list is the values of BounceKind in src/models.ts.
  bounceKind text constraint messagesBounceKindCheck check (
    bounceKind in ('permanent', 'transient', 'undetermined')
  ),

  -- What the mail service or the recipient's server said when the message
  -- failed or bounced. null when nothing was said.
  error text check (error <> ''),
  vendor text check (vendor <> ''),
  vendorId text check (vendorId <> ''),

  constraint messagesVendorPair check ((vendor is null) = (vendorId is null)),
  constraint messagesBounceKind check ((bouncedAt is null) = (bounceKind is null))
);

-- create table does nothing in a database that already has the table, so
-- the state's expression is set here too. In a new database this statement
-- sets the expression the table was created with.
alter table email.messages
  alter column status set expression as (
    case
      when complainedAt is not null then 'complained'
      when bouncedAt is not null then 'bounced'
      when deliveredAt is not null then 'delivered'
      when failedAt is not null then 'failed'
      when sentAt is not null then 'sent'
      when suppressedAt is not null then 'suppressed'
      when unsubscribedAt is not null then 'unsubscribed'
      else 'queued'
    end
  );

create unique index if not exists messagesIdempotencyKey
  on email.messages (idempotencyKey);

create unique index if not exists messagesVendor
  on email.messages (vendor, vendorId)
  where vendorId is not null;

create index if not exists messagesAddress on email.messages (address);

create index if not exists messagesStatus on email.messages (status);

-- The message log is read newest first, one page at a time.
create index if not exists messagesCreatedAt
  on email.messages (createdAt desc, id desc);

-- An address has no space before or after it, and a topic is lower case
-- letters, digits and dashes. The two rules are added here and not in
-- create table, so a database that already has the table gets them too.
do $$
begin
  alter table email.messages
    add constraint messagesAddressTrimmed check (address = btrim(address)),
    add constraint messagesTopicForm check (topic ~ '^[a-z0-9][a-z0-9-]*$');
exception
  when duplicate_object then null;
end;
$$;

create index if not exists messagesUserId
  on email.messages (userId)
  where userId is not null;

create or replace trigger messagesTouchUpdatedAt
  before update on email.messages
  for each row execute function email.touchUpdatedAt();

-- The addresses no mail is sent to. An address has one row. Taking an
-- address off the list deletes its row, and mail is sent to the address
-- again.
create table if not exists email.suppressions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  address text not null check (address <> '' and address = lower(address)),

  -- Why an address is on the suppression list.
  --
  --   bounce     a message to it bounced permanently
  --   complaint  the recipient marked a message as spam
  --   manual     a person or the app added it
  --
  -- The list is the values of SuppressionReason in src/models.ts.
  reason text not null constraint suppressionsReasonCheck check (
    reason in ('bounce', 'complaint', 'manual')
  ),

  -- The message whose bounce or complaint added the address. null for an
  -- address added by hand, or when the message is not in this database.
  messageId uuid references email.messages (id) on delete set null,
  suppressedAt timestamptz not null default now()
);

do $$
begin
  alter table email.suppressions
    add constraint suppressionsAddressTrimmed check (address = btrim(address));
exception
  when duplicate_object then null;
end;
$$;

create unique index if not exists suppressionsAddress
  on email.suppressions (address);

create index if not exists suppressionsMessageId on email.suppressions (messageId);

create index if not exists suppressionsSuppressedAt on email.suppressions (suppressedAt);

create or replace trigger suppressionsTouchUpdatedAt
  before update on email.suppressions
  for each row execute function email.touchUpdatedAt();

-- What an address has said about marketing mail. A row with a topic is the
-- address's answer for that topic. A row with a null topic is its answer for
-- all marketing mail. An address with no row has never unsubscribed.
create table if not exists email.subscriptions (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  address text not null check (address <> '' and address = lower(address)),
  topic text check (topic <> ''),

  -- Whether an address takes marketing mail. The list is the values of
  -- SubscriptionStatus in src/models.ts.
  status text not null constraint subscriptionsStatusCheck check (
    status in ('subscribed', 'unsubscribed')
  ),

  -- When the address last changed its answer.
  changedAt timestamptz not null default now()
);

do $$
begin
  alter table email.subscriptions
    add constraint subscriptionsAddressTrimmed check (address = btrim(address)),
    add constraint subscriptionsTopicForm check (topic ~ '^[a-z0-9][a-z0-9-]*$');
exception
  when duplicate_object then null;
end;
$$;

create unique index if not exists subscriptionsAddressTopic
  on email.subscriptions (address, topic)
  where topic is not null;

create unique index if not exists subscriptionsAddressAll
  on email.subscriptions (address)
  where topic is null;

create or replace trigger subscriptionsTouchUpdatedAt
  before update on email.subscriptions
  for each row execute function email.touchUpdatedAt();

-- The notifications of a bounce or a complaint about a message this
-- database does not hold, each once, by the id the mail service gave the
-- notification. The same notification sent a second time finds its row, so
-- it suppresses no address a second time. A bounce of a message in
-- email.messages needs no row here: the message's bouncedAt says it was
-- reported.
create table if not exists email.notifications (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  vendor text not null check (vendor <> ''),
  vendorId text not null check (vendorId <> '')
);

create unique index if not exists notificationsVendor
  on email.notifications (vendor, vendorId);

create or replace trigger notificationsTouchUpdatedAt
  before update on email.notifications
  for each row execute function email.touchUpdatedAt();
