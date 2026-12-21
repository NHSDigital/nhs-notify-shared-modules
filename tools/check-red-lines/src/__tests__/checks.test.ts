import {
  aggregate,
  checkSdlc1,
  checkSdlc2,
  checkSdlc3,
  checkSdlc4,
  checkSdlc5,
  checkSdlc7,
  checkSdlc8,
} from 'src/checks';

import { context, daysBefore, fakeApi, ok } from 'src/__tests__/helpers';

const R = '/repos/NHSDigital/repo';

const goodRules = [
  {
    type: 'pull_request',
    parameters: {
      required_approving_review_count: 2,
      require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true,
    },
  },
  { type: 'required_signatures' },
  {
    type: 'required_status_checks',
    parameters: { strict_required_status_checks_policy: true },
  },
];

const sdlc1Routes = {
  [`${R}/rules/branches/main`]: ok(goodRules),
  [`${R}/contents/.github/CODEOWNERS`]: ok({}),
  [`${R}/contents/.github/SECURITY.md`]: ok({}),
  [`${R}/dependabot/alerts`]: ok([]),
};

describe('aggregate', () => {
  it('fails before unknown, and treats all-not-applicable as not-applicable', () => {
    expect(
      aggregate([
        { name: 'a', status: 'unknown', message: '' },
        { name: 'b', status: 'fail', message: '' },
      ]),
    ).toBe('fail');
    expect(
      aggregate([
        { name: 'a', status: 'unknown', message: '' },
        { name: 'b', status: 'pass', message: '' },
      ]),
    ).toBe('unknown');
    expect(
      aggregate([{ name: 'a', status: 'not-applicable', message: '' }]),
    ).toBe('not-applicable');
  });
});

describe('SDLC-1', () => {
  it('passes a private repository with rulesets and required files', async () => {
    const result = await checkSdlc1(context(fakeApi(sdlc1Routes)));
    expect(result.status).toBe('pass');
  });

  it('fails when the organisation is outside the enterprise and forking is allowed', async () => {
    const result = await checkSdlc1(
      context(
        fakeApi(sdlc1Routes),
        {},
        { owner: { login: 'someone' }, allow_forking: true },
      ),
    );
    expect(result.status).toBe('fail');
    expect(result.summary).toContain('NHS GitHub enterprise organisation');
    expect(result.summary).toContain('Forking disabled');
  });

  it('falls back to classic protection and reports missing controls', async () => {
    const api = fakeApi({
      ...sdlc1Routes,
      [`${R}/rules/branches/main`]: ok([]),
      [`${R}/branches/main/protection`]: ok({
        required_pull_request_reviews: { required_approving_review_count: 1 },
      }),
    });
    const result = await checkSdlc1(context(api));
    const failing = result.checks
      .filter((c) => c.status === 'fail')
      .map((c) => c.name);
    expect(failing).toEqual([
      'Code owner review required',
      'Stale approvals dismissed on push',
      'Signed commits required',
      'Up-to-date status checks required',
    ]);
  });

  it('fails when no protection applies and is unknown when protection cannot be read', async () => {
    const none = await checkSdlc1(
      context(
        fakeApi({ ...sdlc1Routes, [`${R}/rules/branches/main`]: ok([]) }),
      ),
    );
    expect(
      none.checks.find((c) => c.name === 'Default branch protection')?.status,
    ).toBe('fail');

    const forbidden = await checkSdlc1(
      context(
        fakeApi({
          ...sdlc1Routes,
          [`${R}/rules/branches/main`]: { status: 403, message: 'Forbidden' },
        }),
      ),
    );
    expect(
      forbidden.checks.find((c) => c.name === 'Default branch protection')
        ?.status,
    ).toBe('unknown');
  });

  it('distinguishes disabled Dependabot alerts from missing permission', async () => {
    const disabled = await checkSdlc1(
      context(
        fakeApi({
          ...sdlc1Routes,
          [`${R}/dependabot/alerts`]: {
            status: 403,
            message: 'Dependabot alerts are disabled for this repository.',
          },
        }),
      ),
    );
    expect(disabled.status).toBe('fail');

    const forbidden = await checkSdlc1(
      context(
        fakeApi({
          ...sdlc1Routes,
          [`${R}/dependabot/alerts`]: {
            status: 403,
            message: 'Resource not accessible by integration',
          },
        }),
      ),
    );
    expect(forbidden.status).toBe('unknown');
  });

  it('requires private vulnerability reporting on public repositories', async () => {
    const api = fakeApi({
      ...sdlc1Routes,
      [`${R}/private-vulnerability-reporting`]: ok({ enabled: false }),
    });
    const result = await checkSdlc1(
      context(api, {}, { visibility: 'public', allow_forking: true }),
    );
    expect(result.status).toBe('fail');
    expect(result.summary).toBe(
      'Failing: Private vulnerability reporting enabled',
    );
  });
});

const gate = (status: string, metrics: string[]) =>
  ok({
    projectStatus: {
      status,
      conditions: metrics.map((metricKey) => ({ metricKey, status: 'OK' })),
    },
  });

const coverage = (value: string) =>
  ok({ component: { measures: [{ metric: 'coverage', value }] } });

const deployment = (
  id: number,
  environment: string,
  days: number,
  automated = true,
) => ({
  id,
  environment,
  created_at: daysBefore(days),
  performed_via_github_app: automated ? { slug: 'github-actions' } : null,
});

const dailyRuns = (days: number[]) =>
  ok({
    workflow_runs: days.map((d) => ({
      created_at: daysBefore(d),
      event: 'schedule',
      path: '.github/workflows/build.yaml',
    })),
  });

describe('SDLC-2', () => {
  const sonarWay = [
    'new_violations',
    'new_coverage',
    'new_duplicated_lines_density',
    'new_security_hotspots_reviewed',
  ];

  it('is unknown without a project key', async () => {
    await expect(checkSdlc2(context(fakeApi({})))).resolves.toMatchObject({
      status: 'unknown',
    });
  });

  it('passes with a Sonar way gate and coverage over 50%', async () => {
    const api = fakeApi(
      {},
      {
        '/api/qualitygates': gate('OK', sonarWay),
        '/api/measures': coverage('72.4'),
      },
    );
    const result = await checkSdlc2(context(api, { sonarProjectKey: 'key' }));
    expect(result.status).toBe('pass');
    expect(api.calls).toContain(
      '/api/qualitygates/project_status?projectKey=key&branch=main',
    );
  });

  it('fails on missing conditions or coverage at 50%', async () => {
    const api = fakeApi(
      {},
      {
        '/api/qualitygates': gate('OK', ['new_coverage']),
        '/api/measures': coverage('50'),
      },
    );
    const result = await checkSdlc2(context(api, { sonarProjectKey: 'key' }));
    expect(result.status).toBe('fail');
    expect(result.checks.map((c) => c.status)).toEqual([
      'pass',
      'fail',
      'fail',
    ]);
    expect(result.checks[1].message).toContain('new_duplicated_lines_density');
  });

  it('only fails a missing project when a token was supplied', async () => {
    const withToken = await checkSdlc2(
      context(fakeApi({}, {}, true), { sonarProjectKey: 'key' }),
    );
    const withoutToken = await checkSdlc2(
      context(fakeApi({}, {}, false), { sonarProjectKey: 'key' }),
    );
    expect(withToken.status).toBe('fail');
    expect(withoutToken.status).toBe('unknown');
  });
});

const routes = (overrides = {}) => ({
  [`${R}/environments`]: ok({
    environments: [
      { name: 'app-dev' },
      { name: 'app-prod' },
      { name: 'old-prod' },
    ],
  }),
  [`${R}/deployments?environment=app-prod`]: ok([
    deployment(1, 'app-prod', 3),
    deployment(2, 'app-prod', 10, false),
  ]),
  [`${R}/deployments?environment=old-prod`]: ok([
    deployment(3, 'old-prod', 120),
  ]),
  [`${R}/deployments/1/statuses`]: ok([{ state: 'failure' }]),
  [`${R}/deployments/2/statuses`]: ok([{ state: 'inactive' }]),
  [`${R}/deployments/3/statuses`]: ok([{ state: 'success' }]),
  ...overrides,
});

describe('production deployment red lines', () => {
  it('SDLC-3 fails environments not deployed this quarter, unless ignored', async () => {
    const result = await checkSdlc3(context(fakeApi(routes())));
    expect(result.status).toBe('fail');
    expect(result.summary).toBe('Failing: old-prod');
    const ignored = await checkSdlc3(
      context(fakeApi(routes()), { ignoredEnvironments: ['old-prod'] }),
    );
    expect(ignored.status).toBe('pass');
  });

  it('SDLC-4 fails recent deployments not made by automation', async () => {
    const result = await checkSdlc4(context(fakeApi(routes())));
    expect(result.status).toBe('fail');
    expect(result.checks[0].message).toContain('app-prod#2');
  });

  it('is not applicable when the repository does not deploy to production', async () => {
    await expect(
      checkSdlc3(context(fakeApi({}), { deploysToProduction: false })),
    ).resolves.toMatchObject({ status: 'not-applicable' });
    await expect(
      checkSdlc4(context(fakeApi({}), { deploysToProduction: false })),
    ).resolves.toMatchObject({ status: 'not-applicable' });
  });

  it('is unknown when no environment matches the production pattern', async () => {
    const api = fakeApi(
      routes({
        [`${R}/environments`]: ok({ environments: [{ name: 'app-dev' }] }),
      }),
    );
    const result = await checkSdlc3(context(api));
    expect(result.status).toBe('unknown');
  });

  describe('SDLC-5', () => {
    it('is not applicable without recent commits', async () => {
      const result = await checkSdlc5(
        context(fakeApi({ [`${R}/commits`]: ok([]) })),
      );
      expect(result.status).toBe('not-applicable');
    });

    it('passes with a build every day and a deployment within two weeks', async () => {
      const api = fakeApi(
        routes({
          [`${R}/commits`]: ok([{}]),
          [`${R}/actions/runs`]: dailyRuns([1, 2, 3, 4, 5, 6, 7]),
        }),
      );
      const result = await checkSdlc5(context(api));
      expect(result.status).toBe('pass');
    });

    it('reports days without a build and honours build_workflows', async () => {
      const api = fakeApi(
        routes({
          [`${R}/commits`]: ok([{}]),
          [`${R}/actions/runs`]: dailyRuns([1, 2, 3, 4, 5, 6]),
        }),
      );
      const missing = await checkSdlc5(context(api));
      expect(missing.checks[0].message).toBe(
        'No successful default-branch build on 2026-12-14',
      );

      const filtered = await checkSdlc5(
        context(api, { buildWorkflows: ['other.yaml'] }),
      );
      expect(filtered.checks[0].status).toBe('fail');
    });
  });
});

describe('SDLC-7', () => {
  it('fails critical alerts older than the SLA and ignores lower severities', async () => {
    const api = fakeApi({
      [`${R}/dependabot/alerts`]: ok([
        {
          created_at: daysBefore(20),
          security_advisory: { severity: 'critical' },
        },
        {
          created_at: daysBefore(200),
          security_advisory: { severity: 'medium' },
        },
      ]),
      [`${R}/code-scanning/alerts`]: ok([
        {
          created_at: daysBefore(20),
          rule: { security_severity_level: 'high' },
        },
      ]),
    });
    const result = await checkSdlc7(context(api));
    expect(result.checks.map((c) => c.status)).toEqual(['fail', 'pass']);
    expect(result.checks[0].message).toBe(
      '1 overdue of 1 open critical/high alert(s) (critical 14d / high 30d)',
    );
  });

  it('treats code scanning that is not set up as not applicable', async () => {
    const api = fakeApi({ [`${R}/dependabot/alerts`]: ok([]) });
    const result = await checkSdlc7(context(api));
    expect(result.status).toBe('pass');
    expect(result.checks[1].status).toBe('not-applicable');
  });
});

describe('SDLC-8', () => {
  it.each([
    ['private', undefined, 'pass'],
    ['internal', undefined, 'manual'],
    ['internal', 'Shared across NHS Notify teams', 'pass'],
    ['public', undefined, 'fail'],
    ['public', 'Engineering Board approval EB-123', 'pass'],
  ] as const)(
    '%s with justification %s is %s',
    async (visibility, justification, expected) => {
      const result = await checkSdlc8(
        context(
          fakeApi({}),
          { visibilityJustification: justification },
          { visibility },
        ),
      );
      expect(result.status).toBe(expected);
    },
  );
});
