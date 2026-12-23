import { Email, ForbiddenError, ValidationError } from "@elements/app";
import { BounceEvent, ComplaintEvent, EmailAction } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.emailPackage`
 * or built from other sections of it.
 */
export interface EmailOptions {
  /** The address mail is from. null uses `email.from` of the app's config. */
  fromAddress?: string | null;

  /** The name shown with the from address, such as the company's name. */
  fromName?: string | null;

  /** The address a reply goes to. null uses `email.replyTo` of the app's config. */
  replyTo?: string | null;

  /** The name of the Amazon SES configuration set that publishes events to the SNS topic. */
  configurationSet?: string | null;

  /**
   * The ARN of the Amazon SNS topic the configuration set publishes to. The
   * webhook accepts a notification only from this topic, and reads the
   * region of Amazon's signing certificate from it.
   */
  snsTopicArn?: string | null;

  /** The secret that signs unsubscribe links. `configure` throws `NoSigningSecretError` without one. */
  signingSecret?: string | null;

  /** The app's public address, such as "https://example.com", with no path. Unsubscribe links start with it. */
  baseUrl?: string | null;

  /** The path the app routes the email pages under. Links in the pages start with it. */
  path?: string;

  /**
   * The path the app routes the unsubscribe page at, with no token, such as
   * "/email/unsubscribe". Unsubscribe links are the base URL, this path and
   * the token. An app passes it when its staff pages are under a path only
   * signed in people can open. Null is `path` followed by "/unsubscribe".
   */
  unsubscribePath?: string | null;

  /** The name in the header and the footer of every message. */
  brandName?: string;

  /** The address of a logo image for the header. null shows the brand name as text. */
  logoUrl?: string | null;

  /** The width of the logo in pixels. */
  logoWidth?: number;

  /** The color of links, buttons and the header's rule: six hex digits after a #. */
  accentColor?: string;

  /** The company's postal address, shown in the footer of every message. */
  postalAddress?: string | null;

  /** A name to show for each topic key on the unsubscribe page, such as { newsletter: "the newsletter" }. */
  topics?: Record<string, string>;
}

/**
 * Functions the app passes. A name starting with `on` is an event the
 * package reports. The package calls it inside the `db.tx()` that records
 * the event, so what the hook writes commits with the record, and a hook
 * that throws rolls the record back. A plain verb is a function the app
 * supplies.
 */
export interface EmailHooks {
  /**
   * Decides whether the current session may take an action in the email
   * pages. It is given the action and returns `true` to allow it. Any
   * other answer refuses: `false`, nothing, or a thrown error. With no
   * `authorize` passed, the staff pages and their functions refuse.
   */
  authorize?: (action: EmailAction) => boolean | Promise<boolean>;

  /** A message bounced, for the first time the bounce is reported. */
  onBounced?: (event: BounceEvent) => unknown;

  /** A recipient marked a message as spam, for the first time the complaint is reported. */
  onComplained?: (event: ComplaintEvent) => unknown;

  /**
   * Sends one laid out message, in place of the `send()` of Elements'
   * `Email`. A test passes one that records what it was given.
   */
  transport?: (email: Email) => unknown;

  /**
   * Fetches a URL at Amazon SNS and returns the body as text, in place of
   * the global `fetch`. A test passes one that answers with a local key.
   */
  fetch?: (url: string) => Promise<string>;
}

/**
 * No `signingSecret` was passed to `configure`, so an unsubscribe link can
 * be neither made nor read. `configure` throws it, so an app with no secret
 * fails when it starts and not when it sends a marketing message.
 */
export class NoSigningSecretError extends Error {
  constructor() {
    super("@elements/email: the signingSecret option is missing. Pass signingSecret to email.configure().");
    this.name = "NoSigningSecretError";
  }
}

const DEFAULTS: Required<EmailOptions> = {
  fromAddress: null,
  fromName: null,
  replyTo: null,
  configurationSet: null,
  snsTopicArn: null,
  signingSecret: null,
  baseUrl: null,
  path: "/email",
  unsubscribePath: null,
  brandName: "",
  logoUrl: null,
  logoWidth: 140,
  accentColor: "#2563eb",
  postalAddress: null,
  topics: {},
};

let options: Required<EmailOptions> = DEFAULTS;

let hooks: EmailHooks = {};

/* An option the app left as "" in its config is the same as one it left out. */
function blankToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.trim() === "") {
    return null;
  }

  return value.trim();
}

/**
 * Sets the email options and hooks. Call it in the app's
 * setup/packages.ts, which the web server, the job worker and tests all
 * run. An accent color that is not six hex digits after a # throws,
 * because the color is written into the style of every message. A missing
 * `signingSecret` throws `NoSigningSecretError`, because every marketing
 * message has an unsubscribe link the secret signs. A call that throws
 * leaves the options and hooks of the call before it.
 *
 * @server
 */
export function configure(opts?: EmailOptions, fns?: EmailHooks): void {
  const next = { ...DEFAULTS, ...opts };

  if (!/^#[0-9a-fA-F]{6}$/.test(next.accentColor)) {
    throw new ValidationError("@elements/email: accentColor is six hex digits after a #, such as #2563eb.");
  }

  if (blankToNull(next.signingSecret) === null) {
    throw new NoSigningSecretError();
  }

  next.fromAddress = blankToNull(next.fromAddress);
  next.fromName = blankToNull(next.fromName);
  next.replyTo = blankToNull(next.replyTo);
  next.configurationSet = blankToNull(next.configurationSet);
  next.snsTopicArn = blankToNull(next.snsTopicArn);
  next.signingSecret = blankToNull(next.signingSecret);
  next.baseUrl = blankToNull(next.baseUrl)?.replace(/\/+$/, "") ?? null;
  next.logoUrl = blankToNull(next.logoUrl);
  next.postalAddress = blankToNull(next.postalAddress);
  next.unsubscribePath = blankToNull(next.unsubscribePath)?.replace(/\/+$/, "") ?? null;

  options = next;
  hooks = { ...fns };
}

/** @server */
export function emailOptions(): Required<EmailOptions> {
  return options;
}

/** @server */
export function emailHooks(): EmailHooks {
  return hooks;
}

/**
 * Returns the value of a hook that may be async. A hook the app passes can
 * query the database, and the build then makes it async. The build awaits
 * this call, so the functions that call hooks are written like the rest of
 * the package, without `await`.
 *
 * @redirect to=settleAsync
 */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

/**
 * Throws unless the app's `authorize` hook returns `true` for the action.
 * A hook that returns `false` or nothing throws `ForbiddenError`. With no
 * hook, the `ForbiddenError` has a message that says to pass one. An error
 * the hook throws is thrown unchanged, so an `AuthError` still sends a
 * signed out person to sign in. The hook's answer is waited for, so a hook
 * that reads the user's roles from the database refuses before anything is
 * loaded or written.
 *
 * @server
 */
export function authorize(action: EmailAction): void {
  const hook = hooks.authorize;

  if (!hook) {
    throw new ForbiddenError("@elements/email: pass an authorize function to email.configure() to allow access.");
  }

  if (settle(hook(action)) !== true) {
    throw new ForbiddenError();
  }
}

/** Whether the app's `authorize` hook allows the action. The functions that take the action ask again themselves. */
export function may(action: EmailAction): boolean {
  try {
    authorize(action);
  } catch {
    return false;
  }

  return true;
}
