export type ApiResponse<T> = {
  status: number;
  data?: T;
  message?: string;
  next?: string;
};

const nextLink = (link: string | null): string | undefined =>
  link
    ?.split(',')
    .map((part) => part.trim().split(';'))
    .find(([, ...params]) => params.some((p) => p.trim() === 'rel="next"'))?.[0]
    ?.trim()
    .replace(/^</, '')
    .replace(/>$/, '');

export type Fetcher = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{
  status: number;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
}>;

/** Read-only API access used by the checks. Every call reports its HTTP status so 403/404 can be recorded as missing evidence. */
export type Api = {
  github: <T>(path: string) => Promise<ApiResponse<T>>;
  githubPages: <T>(
    path: string,
    extract: (body: unknown) => T[],
    maxPages?: number,
  ) => Promise<ApiResponse<T[]>>;
  sonar: <T>(path: string) => Promise<ApiResponse<T>>;
  hasSonarToken: boolean;
};

export type ApiOptions = {
  githubApiUrl: string;
  githubToken: string;
  sonarUrl: string;
  sonarToken?: string;
  fetcher?: Fetcher;
};

const request = async <T>(
  fetcher: Fetcher,
  url: string,
  headers: Record<string, string>,
): Promise<ApiResponse<T>> => {
  try {
    const response = await fetcher(url, { headers });
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (response.status >= 200 && response.status < 300) {
      const next = nextLink(response.headers.get('link'));
      return next
        ? { status: response.status, data: body as T, next }
        : { status: response.status, data: body as T };
    }
    const message =
      typeof body === 'object' && body !== null && 'message' in body
        ? String(body.message)
        : `HTTP ${response.status}`;
    return { status: response.status, message };
  } catch (error) {
    return { status: 0, message: (error as Error).message };
  }
};

export const createApi = (options: ApiOptions): Api => {
  const fetcher: Fetcher = options.fetcher ?? fetch;
  const githubHeaders = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${options.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'nhs-notify-check-red-lines',
  };
  const sonarHeaders: Record<string, string> = { Accept: 'application/json' };
  if (options.sonarToken) {
    sonarHeaders.Authorization = `Bearer ${options.sonarToken}`;
  }

  const github = <T>(path: string) =>
    request<T>(fetcher, `${options.githubApiUrl}${path}`, githubHeaders);

  const githubPages = async <T>(
    path: string,
    extract: (body: unknown) => T[],
    maxPages = 10,
  ): Promise<ApiResponse<T[]>> => {
    const items: T[] = [];
    const separator = path.includes('?') ? '&' : '?';
    let url: string | undefined =
      `${options.githubApiUrl}${path}${separator}per_page=100`;
    for (let page = 1; url && page <= maxPages; page += 1) {
      const response: ApiResponse<unknown> = await request<unknown>(
        fetcher,
        url,
        githubHeaders,
      );
      if (response.data === undefined) {
        return page === 1
          ? { status: response.status, message: response.message }
          : { status: 200, data: items };
      }
      items.push(...extract(response.data));
      url = response.next;
    }
    return { status: 200, data: items };
  };

  const sonar = <T>(path: string) =>
    request<T>(fetcher, `${options.sonarUrl}${path}`, sonarHeaders);

  return {
    github,
    githubPages,
    sonar,
    hasSonarToken: Boolean(options.sonarToken),
  };
};
