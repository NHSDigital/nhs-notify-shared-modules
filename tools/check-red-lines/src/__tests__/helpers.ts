import type { Api, ApiResponse } from 'src/api';
import type { CheckContext, RepoData } from 'src/checks';
import { DEFAULT_CONFIG } from 'src/config';
import type { RedLinesConfig } from 'src/types';

export const NOW = new Date('2026-12-21T12:00:00Z');

export const daysBefore = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

type Routes = Record<string, ApiResponse<unknown>>;

/** Fake API keyed by path prefix; unmatched GitHub paths return 404. */
export const fakeApi = (
  github: Routes,
  sonar: Routes = {},
  hasSonarToken = true,
): Api & { calls: string[] } => {
  const calls: string[] = [];
  const lookup = (routes: Routes, path: string) => {
    calls.push(path);
    const key = Object.keys(routes)
      .filter((k) => path.startsWith(k))
      .toSorted((a, b) => b.length - a.length)[0];
    return key ? routes[key] : { status: 404, message: 'Not Found' };
  };
  return {
    calls,
    hasSonarToken,
    github: async <T>(path: string) => lookup(github, path) as ApiResponse<T>,
    githubPages: async <T>(path: string, extract: (body: unknown) => T[]) => {
      const response = lookup(github, path);
      return response.data === undefined
        ? (response as ApiResponse<T[]>)
        : { status: 200, data: extract(response.data) };
    },
    sonar: async <T>(path: string) => lookup(sonar, path) as ApiResponse<T>,
  };
};

export const repoData = (overrides: Partial<RepoData> = {}): RepoData => ({
  name: 'repo',
  owner: { login: 'NHSDigital' },
  visibility: 'private',
  default_branch: 'main',
  allow_forking: false,
  ...overrides,
});

export const context = (
  api: Api,
  config: Partial<RedLinesConfig> = {},
  repo: Partial<RepoData> = {},
): CheckContext => ({
  api,
  owner: 'NHSDigital',
  repo: 'repo',
  repoData: repoData(repo),
  config: { ...DEFAULT_CONFIG, ...config },
  now: NOW,
  cache: new Map(),
});

export const ok = (data: unknown): ApiResponse<unknown> => ({
  status: 200,
  data,
});
