import { db, test, equal, throws } from "@elements/app";
import { BounceKind, MessageKind, MessageStatus, SubscriptionStatus, SuppressionReason } from "./models";

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "email.messages.kind",
    constraint: "messages_kind_check",
    values: Object.values(MessageKind) as string[],
  },
  {
    column: "email.messages.status",
    constraint: "messages_status_check",
    values: Object.values(MessageStatus) as string[],
  },
  {
    column: "email.messages.bounceKind",
    constraint: "messages_bounce_kind_check",
    values: Object.values(BounceKind) as string[],
  },
  {
    column: "email.suppressions.reason",
    constraint: "suppressions_reason_check",
    values: Object.values(SuppressionReason) as string[],
  },
  {
    column: "email.subscriptions.status",
    constraint: "subscriptions_status_check",
    values: Object.values(SubscriptionStatus) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'email.messages'::regclass,
        'email.suppressions'::regclass,
        'email.subscriptions'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

/* The addresses and keys in this file are in no other test file. */
function writeMessage(kind: string, bounceKind: string | null = null): void {
  db.query`
    insert into email.messages (
      address,
      subject,
      kind,
      idempotencyKey,
      bouncedAt,
      bounceKind
    ) values (
      'values@schema.example',
      'Reset your password',
      ${kind},
      ${`schema-values-${kind}-${bounceKind}`},
      case when ${bounceKind}::text is null then null else now() end,
      ${bounceKind}
    )
  `;
}

test("email schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });

  test("a message kind and a bounce kind outside the list are refused", () => {
    writeMessage(MessageKind.Marketing, BounceKind.Transient);

    throws(() => writeMessage("newsletter"));
    throws(() => writeMessage(MessageKind.Transactional, "soft"));
  });

  test("a suppression reason outside the list is refused", () => {
    throws(() => db.query`
      insert into email.suppressions (
        address,
        reason
      ) values (
        'reason@schema.example',
        'blocked'
      )
    `);
  });

  test("a notification row is one for each vendor and id: another vendor, and another id, each add a row", () => {
    const vendorId = `schema-${crypto.randomUUID()}`;

    const write = (vendor: string, id: string): void => {
      db.query`
        insert into email.notifications (
          vendor,
          vendorId
        ) values (
          ${vendor},
          ${id}
        )
      `;
    };

    write("ses", vendorId);
    write("other", vendorId);
    write("ses", `${vendorId}-2`);

    const stored = (): number => {
      return db.query<{ total: number }>`
        select count(*)::int as total
        from email.notifications
        where vendorId like ${`${vendorId}%`}
      `.firstOrThrow().total;
    };

    equal(stored(), 3);
  });

  test("the database refuses a second notification row for one vendor and one id", () => {
    const vendorId = `schema-${crypto.randomUUID()}`;

    db.query`
      insert into email.notifications (
        vendor,
        vendorId
      ) values (
        'ses',
        ${vendorId}
      )
    `;

    const error = throws(() => db.query`
      insert into email.notifications (
        vendor,
        vendorId
      ) values (
        'ses',
        ${vendorId}
      )
    `);

    equal(String(error?.message).includes("notifications_vendor"), true);
  });

  test("a notification row with an empty vendor or an empty id is refused", () => {
    throws(() => db.query`
      insert into email.notifications (
        vendor,
        vendorId
      ) values (
        '',
        'schema-empty-vendor'
      )
    `);

    throws(() => db.query`
      insert into email.notifications (
        vendor,
        vendorId
      ) values (
        'ses',
        ''
      )
    `);
  });

  test("a subscription status outside the list is refused", () => {
    throws(() => db.query`
      insert into email.subscriptions (
        address,
        status
      ) values (
        'status@schema.example',
        'paused'
      )
    `);
  });
});
