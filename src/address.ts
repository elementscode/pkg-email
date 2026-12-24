/*
 * The package's one check of an email address. It is not exported from the
 * package. When @elements/app exports isEmailAddress, the body of the
 * function below becomes a call of it.
 */

/** The most characters an email address has. */
export const EMAIL_ADDRESS_MAX_LENGTH = 254;

/*
 * A character a mail program reads as more than one address, a name, a
 * comment or a new header line: whitespace, a control character, a comma,
 * a semicolon, a colon, angle and square brackets, parentheses, a double
 * quote and a backslash. The expression is one character class, so it
 * reads each character once.
 */
const NOT_IN_AN_ADDRESS = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029,;:<>()[\]"\\]/;

/**
 * Whether the value is exactly one email address: text of at most 254
 * characters, one `@` with text on both sides, and no whitespace, control
 * character, comma, semicolon, colon, bracket, parenthesis, double quote or
 * backslash. `"a@x.test, b@y.test"`, an address followed by a new line, and
 * an array are not. The length is checked before the text is read, and the
 * text is checked as given, so a caller trims it first.
 */
export function isEmailAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > EMAIL_ADDRESS_MAX_LENGTH) {
    return false;
  }

  if (NOT_IN_AN_ADDRESS.test(value)) {
    return false;
  }

  const at = value.indexOf("@");

  return at > 0 && at === value.lastIndexOf("@") && at < value.length - 1;
}

/** Whether the text holds a control character, such as a new line or a tab. */
export function hasControlCharacter(text: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);
}
