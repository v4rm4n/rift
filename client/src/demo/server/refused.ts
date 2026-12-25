/** What the demo turns away, although the server's code is all here: it only makes sense with other people, or with the world outside this browser. */
const REFUSED: [RegExp, string][] = [
  [/^(PUT|DELETE) \/api\/modules\/[^/]+\/people\//, 'Sharing with other people'],
  [/^PUT \/api\/modules\/[^/]+\/link$/, 'A public link'],
  [/^\w+ \/api\/(invite-asks|invites|join|admin\/invites|admin\/invite-asks|trust|knocks)(\/|$)/, 'Inviting people'],
  [/^(POST|PATCH) \/api\/admin\/users/, 'Adding people'],
  [/^POST \/api\/(admin\/mail-test|password|reset|auth\/change-password)/, 'Signing in'],
  [/^PUT \/api\/(task-mail|heir)$/, 'That'],
  [/^(POST|PUT|DELETE) \/api\/(git|gitlab)(\/|$)|^POST \/api\/modules\/[^/]+\/git$/, 'Connecting GitLab'],
]
export function refused(method: string, path: string): string | null {
  if (method === 'GET') return null
  const what = REFUSED.find(([at]) => at.test(`${method} ${path}`))?.[1]
  return what ? `${what} needs a server. This demo runs only in your browser.` : null
}
