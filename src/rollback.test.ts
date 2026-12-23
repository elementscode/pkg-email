/**
 * These tests commit for real, because they prove a rollback: inside a
 * test's own transaction, `db.tx()` joins it and a caught throw rolls
 * nothing back. Every row they commit is for an address at
 * rollbacktest.example, and each test removes what it wrote.
 *
 * @test tx=false
 */
import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { handleEvent } from "./events";
import { BounceEvent, MessageKind, MessageStatus } from "./models";
import { MESSAGE_TAG } from "./outgoing";
import { findMessageByKey, findSuppression } from "./services";

const ADDRESS = "ada@rollbacktest.example";

const KEY = "rollbacktest:1";

const OPTIONS = { signingSecret: "secret-one" };

function cleanUp(): void {
  db.query`
    delete from email.suppressions
    where address like '%@rollbacktest.example'
  `;

  db.query`
    delete from email.messages
    where address like '%@rollbacktest.example'
  `;

  configure(OPTIONS);
}

/* Records a message as sent. The row is written here and not by send(),
   which would commit a job for a message this test deletes. */
function sentMessage(): string {
  return db.query<{ id: string }>`
    insert into email.messages (
      address,
      subject,
      kind,
      idempotencyKey,
      sentAt
    ) values (
      ${ADDRESS},
      'Reset your password',
      ${MessageKind.Transactional}::email.messageKind,
      ${KEY},
      now()
    )
    returning id
  `.firstOrThrow("insert returned no row").id;
}

function bounce(messageId: string) {
  return {
    eventType: "Bounce",
    mail: { messageId: "ses-rollback-1", tags: { [MESSAGE_TAG]: [messageId] } },
    bounce: {
      bounceType: "Permanent",
      bouncedRecipients: [{ emailAddress: ADDRESS }],
    },
  };
}

/* The tests are nested in one block so they run one after another: they
   share the hooks that configure() sets. */
test("email hooks and rollback", () => {
  test("an onBounced that throws leaves the message sent and the address off the suppression list", async () => {
    cleanUp();

    configure(OPTIONS, {
      onBounced: () => {
        throw new Error("the app refused the bounce");
      },
    });

    const id = sentMessage();
    let message = "";

    try {
      await handleEvent(bounce(id));
    } catch (error) {
      message = (error as Error).message;
    }

    equal(message, "the app refused the bounce");
    equal(findMessageByKey(KEY)?.status, MessageStatus.Sent);
    equal(findMessageByKey(KEY)?.vendorId, null);
    equal(findSuppression(ADDRESS), null);

    cleanUp();
  });

  test("an onBounced that returns commits the bounce and the suppression", async () => {
    cleanUp();

    const bounces: BounceEvent[] = [];

    configure(OPTIONS, { onBounced: (event) => { bounces.push(event); } });

    const id = sentMessage();

    await handleEvent(bounce(id));

    equal(findMessageByKey(KEY)?.status, MessageStatus.Bounced);
    equal(findSuppression(ADDRESS)?.messageId, id);
    equal(bounces.length, 1);

    cleanUp();
  });
});
