import { AuthError, ForbiddenError, ValidationError, session } from "@elements/app";
import { isEmailAddress } from "./address";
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

  /** The secret that signs the token of an unsubscribe link. `configure` throws `NoSigningSecretError` without one. */
  signingSecret?: string | null;

  /** The name in the header and the footer of every message. */
  brandName?: string;

  /** The address of a logo image for the header. null shows the brand name as text. */
  logoUrl?: string | null;

  /** The width of the logo in pixels. */
  logoWidth?: number;

  /** The color of the rule under the layout's header: six hex digits after a #. */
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
  brandName: "",
  logoUrl: null,
  logoWidth: 140,
  accentColor: "#2563eb",
  postalAddress: null,
  topics: {},
};

/*
 * The actions a person who is not signed in may be allowed by the app's
 * hook. There are none: both actions are for the staff pages. The
 * unsubscribe page and its two @rpc functions ask for no action, because
 * the signed token of the link is the permission, and the Amazon SNS route
 * asks for none, because it verifies Amazon's signature and the topic.
 */
const PUBLIC_ACTIONS: EmailAction[] = [];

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
 * message has an unsubscribe link whose token the secret signs. A call that throws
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
  // Each is the one address of a header of every message.
  if (next.fromAddress !== null && !isEmailAddress(next.fromAddress)) {
    throw new ValidationError("@elements/email: fromAddress is one email address with no name, such as hello@example.com.");
  }

  if (next.replyTo !== null && !isEmailAddress(next.replyTo)) {
    throw new ValidationError("@elements/email: replyTo is one email address with no name, such as hello@example.com.");
  }

  next.logoUrl = blankToNull(next.logoUrl);
  next.postalAddress = blankToNull(next.postalAddress);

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
 * Throws unless the app's `authorize` hook returns `true` for the action.
 * With nobody signed in it throws `AuthError` and does not ask the hook.
 * A hook that returns `false` or nothing throws `ForbiddenError`. With no
 * hook, the `ForbiddenError` has a message that says to pass one. An error
 * the hook throws is thrown unchanged, so an `AuthError` still sends a
 * signed out person to sign in. A call of `authorize(action)` runs
 * authorizeAsync, which the build awaits, so a hook that reads the user's
 * roles from the database refuses before anything is loaded or written.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: EmailAction): void {
  throw new Error("@elements/email: authorize() is called through authorizeAsync().");
}

/**
 * Waits for the app's `authorize` hook and throws unless it returned true.
 *
 * @server
 */
export async function authorizeAsync(action: EmailAction): Promise<void> {
  // The one message kept says what an app with no hook has to do.
  if (!hooks.authorize) {
    throw new ForbiddenError("@elements/email: pass an authorize function to email.configure() to allow access.");
  }

  // Nobody is signed in: the package refuses with the error a missing sign
  // in gives, which the app answers with its sign-in page, and the hook is
  // not asked.
  if (!PUBLIC_ACTIONS.includes(action) && !session.isLoggedIn()) {
    throw new AuthError();
  }

  if ((await hooks.authorize(action)) !== true) {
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
