import { QueryClient, QueryFunction } from "@tanstack/react-query";

export const API_BASE = "__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__";

/* Session token: kept in memory; persisted to storage only when the browser allows it. */
let memToken: string | null = null;
const KEY = "twiggy_token";
export function getToken(): string | null {
  if (memToken) return memToken;
  try { memToken = window.localStorage.getItem(KEY); } catch { /* sandboxed */ }
  return memToken;
}
export function setToken(t: string | null) {
  memToken = t;
  try { t ? window.localStorage.setItem(KEY, t) : window.localStorage.removeItem(KEY); } catch { /* ignore */ }
}
export const authHeaders = (): Record<string, string> => { const t = getToken(); return t ? { Authorization: `Bearer ${t}` } : {}; };

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: any) { super(message); }
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    let body: any = {};
    try { body = await res.json(); } catch { /* */ }
    throw new ApiError(res.status, body.error || "ERROR", body.message || res.statusText, body);
  }
}

export async function apiRequest(method: string, url: string, data?: unknown): Promise<Response> {
  const res = await fetch(`${API_BASE}${url}`, {
    method,
    headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...authHeaders() },
    body: data ? JSON.stringify(data) : undefined,
  });
  await throwIfResNotOk(res);
  return res;
}
export const api = async <T = any>(method: string, url: string, data?: unknown): Promise<T> => (await apiRequest(method, url, data)).json();

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: { on401: UnauthorizedBehavior }) => QueryFunction<T> =
  ({ on401 }) =>
  async ({ queryKey }) => {
    const res = await fetch(`${API_BASE}${queryKey.join("/")}`, { headers: authHeaders() });
    if (on401 === "returnNull" && res.status === 401) return null;
    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { queryFn: getQueryFn({ on401: "throw" }), refetchInterval: false, refetchOnWindowFocus: false, staleTime: 30_000, retry: false },
    mutations: { retry: false },
  },
});
