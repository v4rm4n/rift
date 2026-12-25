const WHY: Record<string, string> = {
  not_invited: 'You don’t have a Rift account yet. Ask your admin to invite you. If they already did, use the address the invite was sent to.',
  full: 'This Rift has as many people as it is set up for. Ask an admin to make room.',
  email_not_verified: 'Google can’t confirm that this address is yours. Use your work account, or your email and password.',
  account_not_linked: 'Google can’t confirm that this address is yours. Use your work account, or your email and password.',
  state_mismatch: 'That took too long, or started from a different address than Rift’s own. Try once more.',
  BANNED_USER: 'This account has been deactivated. Ask your admin to turn it back on.',
  access_denied: 'No problem, nothing was shared. You can sign in whenever you like.',
}
/** What went wrong at Google, from the address it sent someone back to. */
export function whyNot(): string {
  const code = new URLSearchParams(location.search).get('error')
  return code ? WHY[code] ?? 'Signing in with Google didn’t work. Try again, or use your email and password.' : ''
}
