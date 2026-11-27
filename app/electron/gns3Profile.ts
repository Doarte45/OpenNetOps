// What a successful gns3:connect does to the remembered GNS3 password.

/** The password to store after connecting: a string to save, null to forget
 *  the stored one, or undefined to leave it as it is.
 *
 *  - typed + remember     -> save what was typed
 *  - typed, no remember   -> forget
 *  - none typed + remember -> keep the stored one (it was just used)
 *  - none typed, no remember -> forget: unticking "Remember password" must
 *    not leave the old password on disk. */
export function gns3PasswordAfterConnect(
  typed: string | null,
  remember: boolean,
): string | null | undefined {
  if (!remember) return null;
  return typed ?? undefined;
}
