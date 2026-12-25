export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

async function send(method: string, path: string, body?: unknown): Promise<any> {
  const raw = body instanceof Blob
  let r: Response
  try {
    r = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': raw ? body.type || 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, "Can't reach Rift. Check your connection.")
  }
  const out = r.headers.get('content-type')?.includes('json') ? await r.json() : null
  if (!r.ok) throw new ApiError(r.status, out?.error ?? out?.message ?? 'Something went wrong. Try again.')
  return out
}

export const api = {
  get: <T = any>(path: string): Promise<T> => send('GET', path),
  post: <T = any>(path: string, body: unknown = {}): Promise<T> => send('POST', path, body),
  put: <T = any>(path: string, body: unknown = {}): Promise<T> => send('PUT', path, body),
  patch: <T = any>(path: string, body: unknown = {}): Promise<T> => send('PATCH', path, body),
  del: <T = any>(path: string): Promise<T> => send('DELETE', path),
}
