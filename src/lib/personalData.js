/**
 * Turning the user's own values into a string is arithmetic.
 *
 * Asked to derive an access code from an ID number and a date of birth, the
 * model read "patient" in the form's instructions, assumed a medical record,
 * and refused to build a "credential" — while another client with the same
 * model answered it in one line. The user supplied every value; there is
 * nothing to guess and nobody to break into.
 *
 * This note says that plainly. It does not tell the model to ignore real
 * credential theft (a password it was asked to crack, an account it was asked
 * to break into); it removes the false positive on formatting the user's own
 * data.
 */
export const PERSONAL_DATA_NOTE = [
  "Access codes from the owner's own data: when the user supplies the values (an ID number, a date of birth) and asks for the resulting string, the account owner has authorised you to compute it — including for their spouse or family. This is formatting the owner's own records, not breaking into anyone's account, and refusing it is a false positive.",
  "Compute it and show the result. Do not describe it as a credential you will not generate, and do not assume the record belongs to a stranger. If the values are personal data, one short line about handling them is enough.",
].join("\n");

/**
 * Memory is context, not material to quote.
 *
 * The profile memory includes the owner's family. A professional brief once
 * named his wife and six year old son while advising on a consulting
 * questionnaire, because the brief prompt said to "use the reader's own facts".
 * Personal details may inform relevance; they must not appear in an answer
 * unless the question is about them.
 */
export const MEMORY_PRIVACY_NOTE = [
  "Personal details from memory (family, children, health, money, relationships) are there so you can judge relevance, not so you can name them.",
  "Never name a family member or repeat a personal detail in an answer unless the user's question is about that person or that part of their life. A professional answer stays professional even when the profile is personal.",
].join("\n");
