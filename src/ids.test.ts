import { NotFoundError, equal, session, test } from "@elements/app";
import { configure } from "./configure";
import * as rpc from "./rpc";
import { isSuppressed, suppress } from "./services";

/* Every address here is invented, and no mail server is called. */

const STAFF = "0193e4a0-0000-7000-8000-00000000c001";

/*
 * Each `@rpc` function of the package, with whether it takes the id of a
 * row. The call is given the value to send as that id. A new `@rpc`
 * function fails the first test until it has a row here.
 */
const RPC_FUNCTIONS: Record<string, { takesId: boolean; call: (id: unknown) => unknown }> = {
  removeSuppression: { takesId: true, call: (id) => rpc.removeSuppression(id as string) },
  addSuppression: { takesId: false, call: () => undefined },
  unsubscribeWithToken: { takesId: false, call: () => undefined },
  resubscribeWithToken: { takesId: false, call: () => undefined },
};

/* Values that are not a row's id, each made from the id of a row. */
function notTheId(id: string): Record<string, unknown> {
  return {
    "a list holding the id": [id],
    "an object whose toString returns the id": { toString: () => id },
    "a number": 7,
    "the id with spaces around it": ` ${id} `,
    "the id in capitals": id.toUpperCase(),
    "the id in braces": `{${id}}`,
    "the id without dashes": id.replace(/-/g, ""),
  };
}

/* What the call throws, or undefined when it throws nothing. */
async function errorOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }

  return undefined;
}

test("the id an @rpc function is sent", () => {
  test("the table names every @rpc function of the package", () => {
    equal(Object.keys(rpc).sort(), Object.keys(RPC_FUNCTIONS).sort());
  });

  test("a value that is not the id is refused before the hook is asked, and the row stays", async () => {
    const address = `kept.${crypto.randomUUID().slice(0, 8)}@ids.example`;
    const { suppression } = suppress(address);
    const values = notTheId(suppression.id);
    let asked = 0;

    session.login(STAFF);

    configure({ signingSecret: "secret-one" }, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    for (const [name, each] of Object.entries(RPC_FUNCTIONS)) {
      if (!each.takesId) {
        continue;
      }

      for (const what of Object.keys(values)) {
        equal((await errorOf(() => each.call(values[what]))) instanceof NotFoundError, true, `${name}: ${what}`);
        equal(asked, 0, `${name}: ${what}: the hook was not asked`);
        equal(isSuppressed(address), true, `${name}: ${what}: the row stays`);
      }
    }

    equal(rpc.removeSuppression(suppression.id).id, suppression.id);
    equal(asked, 1);

    session.logout();
    configure({ signingSecret: "secret-one" });
  });
});
