import { type Fetcher, createApi } from 'src/api';

type Reply = { status: number; body?: unknown; link?: string };

const fetcher = (replies: Record<string, Reply>) => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fn: Fetcher = async (url, init) => {
    seen.push({ url, headers: init.headers });
    const reply = replies[url];
    if (!reply) {
      throw new Error(`unexpected ${url}`);
    }
    return {
      status: reply.status,
      headers: {
        get: (name: string) => (name === 'link' ? (reply.link ?? null) : null),
      },
      text: async () =>
        reply.body === undefined ? '' : JSON.stringify(reply.body),
    };
  };
  return { fn, seen };
};

const options = {
  githubApiUrl: 'https://api.test',
  githubToken: 't',
  sonarUrl: 'https://sonar.test',
};

describe('createApi', () => {
  it('follows Link rel="next" for cursor pagination', async () => {
    const { fn } = fetcher({
      'https://api.test/repos/o/r/dependabot/alerts?state=open&per_page=100': {
        status: 200,
        body: [{ id: 1 }],
        link: '<https://api.test/next?after=abc>; rel="next", <https://api.test/first>; rel="first"',
      },
      'https://api.test/next?after=abc': { status: 200, body: [{ id: 2 }] },
    });
    const api = createApi({ ...options, fetcher: fn });
    const result = await api.githubPages(
      '/repos/o/r/dependabot/alerts?state=open',
      (b) => b as { id: number }[],
    );
    expect(result).toEqual({ status: 200, data: [{ id: 1 }, { id: 2 }] });
  });

  it('returns the error status and message from the first page', async () => {
    const { fn } = fetcher({
      'https://api.test/x?per_page=100': {
        status: 403,
        body: { message: 'Dependabot alerts are disabled' },
      },
    });
    const result = await createApi({ ...options, fetcher: fn }).githubPages(
      '/x',
      (b) => b as unknown[],
    );
    expect(result).toEqual({
      status: 403,
      message: 'Dependabot alerts are disabled',
    });
  });

  it('keeps earlier pages when a later page fails', async () => {
    const { fn } = fetcher({
      'https://api.test/x?per_page=100': {
        status: 200,
        body: [1],
        link: '<https://api.test/p2>; rel="next"',
      },
      'https://api.test/p2': { status: 500 },
    });
    const result = await createApi({ ...options, fetcher: fn }).githubPages(
      '/x',
      (b) => b as number[],
    );
    expect(result).toEqual({ status: 200, data: [1] });
  });

  it('reports network errors as status 0 and only sends a Sonar token when given', async () => {
    const { fn, seen } = fetcher({});
    const api = createApi({ ...options, fetcher: fn });
    expect(await api.github('/missing')).toEqual({
      status: 0,
      message: 'unexpected https://api.test/missing',
    });
    await api.sonar('/api');
    expect(seen.at(-1)?.headers.Authorization).toBeUndefined();
    expect(api.hasSonarToken).toBe(false);

    const withToken = fetcher({
      'https://sonar.test/api': { status: 200, body: { ok: true } },
    });
    const sonarApi = createApi({
      ...options,
      sonarToken: 's',
      fetcher: withToken.fn,
    });
    expect(await sonarApi.sonar('/api')).toEqual({
      status: 200,
      data: { ok: true },
    });
    expect(withToken.seen[0].headers.Authorization).toBe('Bearer s');
  });
});
