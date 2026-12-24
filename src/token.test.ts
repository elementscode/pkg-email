import { test, equal } from "@elements/app";
import { createHmac } from "#crypto";
import { NoSigningSecretError, configure } from "./configure";
import { readToken, signToken } from "./token";

async function errorOf(call: () => unknown): Promise<Error | null> {
  try {
    await call();
  } catch (error) {
    return error as Error;
  }

  return null;
}

/* The tests are nested in one block so they run one after another: they
   share what configure() sets. */
test("token", () => {
  test("a token reads back as the address in lower case and the topic", () => {
    configure({ signingSecret: "secret-one" });

    const token = signToken({ address: " Ada@Example.com ", topic: "newsletter" });

    equal(readToken(token), { address: "ada@example.com", topic: "newsletter" });
  });

  test("the purpose is signed with the payload: the secret's signature of the payload alone is not a token", () => {
    configure({ signingSecret: "secret-one" });

    const payload = signToken({ address: "ada@example.com", topic: "newsletter" }).split(".")[0];
    const bare = createHmac("sha256", "secret-one").update(payload).digest("base64url");
    const other = createHmac("sha256", "secret-one").update(`another purpose\n${payload}`).digest("base64url");
    const own = createHmac("sha256", "secret-one").update(`@elements/email unsubscribe v1\n${payload}`).digest("base64url");

    equal(readToken(`${payload}.${bare}`), null);
    equal(readToken(`${payload}.${other}`), null);
    equal(readToken(`${payload}.${own}`), { address: "ada@example.com", topic: "newsletter" });
    equal(readToken(`${"a".repeat(200000)}.${own}`), null);
  });

  test("a token for all marketing mail reads back with a null topic", () => {
    configure({ signingSecret: "secret-one" });

    equal(readToken(signToken({ address: "ada@example.com", topic: null })), {
      address: "ada@example.com",
      topic: null,
    });
  });

  test("the same address, topic and secret make the same token", () => {
    configure({ signingSecret: "secret-one" });

    const scope = { address: "ada@example.com", topic: "newsletter" };

    equal(signToken(scope), signToken(scope));
  });

  test("a token whose address was changed is refused", () => {
    configure({ signingSecret: "secret-one" });

    const token = signToken({ address: "ada@example.com", topic: "newsletter" });
    const signature = token.slice(token.indexOf(".") + 1);
    const other = Buffer.from(JSON.stringify({ a: "bob@example.com", t: "newsletter" })).toString("base64url");

    equal(readToken(`${other}.${signature}`), null);
  });

  test("a token whose signature was changed or cut off is refused", () => {
    configure({ signingSecret: "secret-one" });

    const token = signToken({ address: "ada@example.com", topic: null });
    const last = token.endsWith("A") ? "B" : "A";

    equal(readToken(token.slice(0, -1) + last), null);
    equal(readToken(token.slice(0, token.indexOf("."))), null);
    equal(readToken(token.slice(0, token.indexOf(".") + 1)), null);
  });

  test("a token signed with another secret is refused", () => {
    configure({ signingSecret: "secret-one" });

    const token = signToken({ address: "ada@example.com", topic: null });

    configure({ signingSecret: "secret-two" });

    equal(readToken(token), null);
  });

  test("text that is not a token is refused", () => {
    configure({ signingSecret: "secret-one" });

    equal(readToken(""), null);
    equal(readToken(undefined), null);
    equal(readToken("abc"), null);
    equal(readToken(".abc"), null);
    equal(readToken("a.b.c"), null);
  });

  test("with no signing secret, configure throws and the secret before it still signs", async () => {
    configure({ signingSecret: "secret-one" });

    const scope = { address: "ada@example.com", topic: null };
    const token = signToken(scope);

    equal(await errorOf(() => configure()) instanceof NoSigningSecretError, true);
    equal(await errorOf(() => configure({ signingSecret: "" })) instanceof NoSigningSecretError, true);
    equal(signToken(scope), token);
    equal(readToken(token), scope);
  });

  test("a signing secret of only spaces is refused like none, and a token signed with an empty key is not read", async () => {
    configure({ signingSecret: "secret-one" });

    const scope = { address: "ada@example.com", topic: null };
    const payload = Buffer.from(JSON.stringify({ a: scope.address, t: scope.topic }), "utf8").toString("base64url");

    for (const signingSecret of ["", "   ", null, undefined]) {
      const forged = `${payload}.${createHmac("sha256", signingSecret ?? "").update(payload).digest("base64url")}`;

      equal(await errorOf(() => configure({ signingSecret })) instanceof NoSigningSecretError, true);
      equal(readToken(forged), null);
      equal(readToken(`${payload}.`), null);
      equal(readToken(""), null);
    }

    equal(readToken(signToken(scope)), scope);
  });

  test("a token is one segment of a path: it reads back from a link an app made with it", () => {
    configure({ signingSecret: "secret-one" });

    const scope = { address: "ada+news@example.com", topic: "newsletter" };
    const token = signToken(scope);

    /* An app joins its own URL, its own route and the token. */
    const link = new URL(`https://app.example.com/t-unsubscribe/${token}`);

    equal(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token), true);
    equal(link.pathname, `/t-unsubscribe/${token}`);
    equal(readToken(link.pathname.split("/").pop()), scope);
  });
});
