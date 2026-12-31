import { keepPreviousData, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App } from 'antd';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body: Record<string, unknown>) {
    super(message);
  }
}

export async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/portal${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'x-requested-with': 'userauth', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'userauth cannot be reached. Check your network and try again.', {});
  }
  const text = await res.text();
  const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong. Try again.', data);
  return data as T;
}

export const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status > 0 && e.status < 500), staleTime: 5_000, refetchOnWindowFocus: false } },
});
// A session that ended anywhere brings the user back to the sign-in page.
queryClient.getQueryCache().subscribe((ev) => {
  const e = ev.query.state.error;
  if (ev.type === 'updated' && ev.query.queryKey[0] !== '/me' && e instanceof ApiError && e.status === 401) void queryClient.invalidateQueries({ queryKey: ['/me'] });
});

export const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export function useGet<T>(path: string | null) {
  return useQuery<T>({ queryKey: [path], queryFn: () => call<T>('GET', path!), enabled: path !== null, placeholderData: keepPreviousData });
}

/** Runs a change, refreshes what is on screen and says what happened. */
export function useAct() {
  const { message } = App.useApp();
  const client = useQueryClient();
  const m = useMutation({
    mutationFn: ({ method, path, body }: { method: string; path: string; body?: unknown; done?: string }) => call<any>(method, path, body),
    onSuccess: async (_r, v) => {
      if (v.done) void message.success(v.done);
      await client.invalidateQueries();
    },
    onError: (e: Error) => void message.error(e.message, 6),
  });
  const run = (method: string, path: string, body?: unknown, done?: string) => m.mutateAsync({ method, path, body, done });
  return { run, busy: m.isPending };
}

export interface Me {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  isAdmin: boolean;
  isSuperAdmin: boolean;
  notifications: { id: string; message: string; createdAt: string }[];
}
export interface Paged<T> {
  total: number;
  rows: T[];
}
