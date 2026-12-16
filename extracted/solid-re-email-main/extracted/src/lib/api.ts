const rawBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
export const API_BASE_URL = rawBase.replace(/\/$/, '');

let inMemorySessionToken: string | null = null;

export function setInMemorySessionToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getInMemorySessionToken(): string | null {
  return inMemorySessionToken;
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit & { tokenOverride?: string } = {}
): Promise<T> {
  const { tokenOverride, ...fetchOpts } = options;
  const headers = new Headers(fetchOpts.headers);
  headers.set('X-Requested-With', 'SoidrMailClient');

  const token = tokenOverride || inMemorySessionToken;
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (typeof fetchOpts.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(buildApiUrl(path), {
      ...fetchOpts,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(
      'Unable to reach the Soidr Mail backend server. Please verify your connection or API URL.',
      0
    );
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) {
      throw new ApiError(`Request failed (${response.status})`, response.status);
    }
    return (await response.text()) as unknown as T;
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const errMsg =
      typeof data.error === 'string'
        ? data.error
        : `Request failed (${response.status})`;
    throw new ApiError(errMsg, response.status);
  }

  return data as T;
}

export function getWebSocketUrl(): string {
  if (API_BASE_URL) {
    const parsed = new URL(API_BASE_URL);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenPart = inMemorySessionToken ? `?token=${encodeURIComponent(inMemorySessionToken)}` : '';
    return `${proto}//${parsed.host}/ws${tokenPart}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const tokenPart = inMemorySessionToken ? `?token=${encodeURIComponent(inMemorySessionToken)}` : '';
  return `${proto}//${window.location.host}/ws${tokenPart}`;
}
