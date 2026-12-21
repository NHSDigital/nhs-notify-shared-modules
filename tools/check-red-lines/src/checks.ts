import type { Api } from 'src/api';
import type {
  CheckDetail,
  EvidenceStatus,
  RedLineId,
  RedLinesConfig,
} from 'src/types';

const DAY_MS = 24 * 60 * 60 * 1000;
export const QUARTER_DAYS = 92;
export const FORTNIGHT_DAYS = 14;
export const DAILY_BUILD_WINDOW_DAYS = 7;
const MAX_DEPLOYMENTS_PER_ENVIRONMENT = 30;
const MAX_STATUS_LOOKUPS_PER_ENVIRONMENT = 10;

export type RepoData = {
  name: string;
  owner: { login: string };
  visibility: 'public' | 'private' | 'internal';
  default_branch: string;
  allow_forking?: boolean;
  archived?: boolean;
};

export type Evaluation = {
  status: EvidenceStatus;
  summary: string;
  checks: CheckDetail[];
};

export type CheckContext = {
  api: Api;
  owner: string;
  repo: string;
  repoData: RepoData;
  config: RedLinesConfig;
  now: Date;
  cache: Map<string, Promise<unknown>>;
};

const memo = <T>(
  ctx: CheckContext,
  key: string,
  factory: () => Promise<T>,
): Promise<T> => {
  if (!ctx.cache.has(key)) {
    ctx.cache.set(key, factory());
  }
  return ctx.cache.get(key) as Promise<T>;
};

const repoPath = (ctx: CheckContext) => `/repos/${ctx.owner}/${ctx.repo}`;

const daysAgo = (ctx: CheckContext, iso: string) =>
  (ctx.now.getTime() - Date.parse(iso)) / DAY_MS;

const detail = (
  name: string,
  status: EvidenceStatus,
  message: string,
  reference?: string,
): CheckDetail =>
  reference ? { name, status, message, reference } : { name, status, message };

const unavailable = (status: number, message?: string) => {
  const reason = message ? `: ${message}` : '';
  return `evidence unavailable (HTTP ${status}${reason})`;
};

/** Any failure fails the red line; otherwise missing evidence keeps it unknown. Not-applicable sub-checks are ignored. */
export const aggregate = (checks: CheckDetail[]): EvidenceStatus => {
  const relevant = checks.filter((c) => c.status !== 'not-applicable');
  if (relevant.length === 0) {
    return 'not-applicable';
  }
  for (const status of ['fail', 'unknown', 'manual'] as const) {
    if (relevant.some((c) => c.status === status)) {
      return status;
    }
  }
  return 'pass';
};

const summarise = (checks: CheckDetail[], passSummary: string): Evaluation => {
  const status = aggregate(checks);
  if (status === 'pass' || status === 'not-applicable') {
    return { status, summary: passSummary, checks };
  }
  const problems = checks
    .filter((c) => c.status === status)
    .map((c) => c.name)
    .join('; ');
  const prefixes = {
    fail: 'Failing',
    manual: 'Needs review',
    unknown: 'No evidence',
  } as const;
  const prefix = prefixes[status];
  return { status, summary: `${prefix}: ${problems}`, checks };
};

// ---------------------------------------------------------------------------
// SDLC-1: NHS GitHub enterprise + securing-repositories configuration
// ---------------------------------------------------------------------------

type BranchRule = { type: string; parameters?: Record<string, unknown> | null };

type BranchProtectionSummary = {
  source: string;
  pullRequest: boolean;
  approvals: number;
  codeOwnerReview: boolean;
  dismissStale: boolean;
  signedCommits: boolean;
  strictStatusChecks: boolean;
};

const fromRulesets = (rules: BranchRule[]): BranchProtectionSummary => {
  const pr = rules.find((r) => r.type === 'pull_request')?.parameters ?? {};
  const checks =
    rules.find((r) => r.type === 'required_status_checks')?.parameters ?? {};
  return {
    source: 'repository rulesets',
    pullRequest: rules.some((r) => r.type === 'pull_request'),
    approvals: Number(pr.required_approving_review_count ?? 0),
    codeOwnerReview: pr.require_code_owner_review === true,
    dismissStale: pr.dismiss_stale_reviews_on_push === true,
    signedCommits: rules.some((r) => r.type === 'required_signatures'),
    strictStatusChecks: checks.strict_required_status_checks_policy === true,
  };
};

type ClassicProtection = {
  required_pull_request_reviews?: {
    required_approving_review_count?: number;
    require_code_owner_reviews?: boolean;
    dismiss_stale_reviews?: boolean;
  };
  required_signatures?: { enabled?: boolean };
  required_status_checks?: { strict?: boolean };
};

const fromClassic = (p: ClassicProtection): BranchProtectionSummary => ({
  source: 'classic branch protection',
  pullRequest: p.required_pull_request_reviews !== undefined,
  approvals:
    p.required_pull_request_reviews?.required_approving_review_count ?? 0,
  codeOwnerReview:
    p.required_pull_request_reviews?.require_code_owner_reviews === true,
  dismissStale: p.required_pull_request_reviews?.dismiss_stale_reviews === true,
  signedCommits: p.required_signatures?.enabled === true,
  strictStatusChecks: p.required_status_checks?.strict === true,
});

const branchProtectionChecks = async (
  ctx: CheckContext,
): Promise<CheckDetail[]> => {
  const branch = encodeURIComponent(ctx.repoData.default_branch);
  const rules = await ctx.api.github<BranchRule[]>(
    `${repoPath(ctx)}/rules/branches/${branch}`,
  );
  let summary: BranchProtectionSummary | undefined;
  if (rules.data && rules.data.length > 0) {
    summary = fromRulesets(rules.data);
  } else {
    const classic = await ctx.api.github<ClassicProtection>(
      `${repoPath(ctx)}/branches/${branch}/protection`,
    );
    if (classic.data) {
      summary = fromClassic(classic.data);
    } else if (rules.data && classic.status === 404) {
      return [
        detail(
          'Default branch protection',
          'fail',
          `No rulesets or branch protection apply to ${ctx.repoData.default_branch}`,
        ),
      ];
    } else {
      return [
        detail(
          'Default branch protection',
          'unknown',
          unavailable(
            rules.status || classic.status,
            rules.message ?? classic.message,
          ),
        ),
      ];
    }
  }

  const check = (name: string, ok: boolean, message: string) =>
    detail(name, ok ? 'pass' : 'fail', `${message} (${summary.source})`);

  return [
    check(
      'Pull request review required on default branch',
      summary.pullRequest && summary.approvals >= 1,
      `${summary.approvals} approving review(s) required`,
    ),
    check(
      'Code owner review required',
      summary.codeOwnerReview,
      summary.codeOwnerReview
        ? 'Code owner review is required'
        : 'Code owner review is not required',
    ),
    check(
      'Stale approvals dismissed on push',
      summary.dismissStale,
      summary.dismissStale
        ? 'Stale approvals are dismissed'
        : 'Stale approvals are not dismissed',
    ),
    check(
      'Signed commits required',
      summary.signedCommits,
      summary.signedCommits
        ? 'Signed commits are required'
        : 'Signed commits are not required',
    ),
    check(
      'Up-to-date status checks required',
      summary.strictStatusChecks,
      summary.strictStatusChecks
        ? 'Branches must be up to date with passing status checks'
        : 'Strict required status checks are not enforced',
    ),
  ];
};

const fileExistsCheck = async (
  ctx: CheckContext,
  name: string,
  candidates: string[],
): Promise<CheckDetail> => {
  const statuses: number[] = [];
  for (const candidate of candidates) {
    const response = await ctx.api.github<unknown>(
      `${repoPath(ctx)}/contents/${candidate}?ref=${encodeURIComponent(ctx.repoData.default_branch)}`,
    );
    if (response.data !== undefined) {
      return detail(name, 'pass', `Found ${candidate}`);
    }
    statuses.push(response.status);
  }
  return statuses.every((s) => s === 404)
    ? detail(name, 'fail', `None of ${candidates.join(', ')} exist`)
    : detail(
        name,
        'unknown',
        unavailable(statuses.find((s) => s !== 404) ?? 0),
      );
};

type DependabotAlert = {
  created_at: string;
  html_url?: string;
  security_advisory?: { severity?: string };
};

const dependabotAlerts = (ctx: CheckContext) =>
  memo(ctx, 'dependabot-alerts', () =>
    ctx.api.githubPages<DependabotAlert>(
      `${repoPath(ctx)}/dependabot/alerts?state=open`,
      (body) => body as DependabotAlert[],
    ),
  );

const isDisabledMessage = (message?: string) => /disabled/i.test(message ?? '');

const dependabotEnabledCheck = async (
  ctx: CheckContext,
): Promise<CheckDetail> => {
  const alerts = await dependabotAlerts(ctx);
  if (alerts.data) {
    return detail(
      'Dependabot alerts enabled',
      'pass',
      'Dependabot alerts are enabled',
    );
  }
  if (alerts.status === 403 && isDisabledMessage(alerts.message)) {
    return detail(
      'Dependabot alerts enabled',
      'fail',
      'Dependabot alerts are disabled',
    );
  }
  return detail(
    'Dependabot alerts enabled',
    'unknown',
    `${unavailable(alerts.status, alerts.message)}; grant security-events: read`,
  );
};

const privateVulnerabilityReportingCheck = async (
  ctx: CheckContext,
): Promise<CheckDetail> => {
  const name = 'Private vulnerability reporting enabled';
  const pvr = await ctx.api.github<{ enabled: boolean }>(
    `${repoPath(ctx)}/private-vulnerability-reporting`,
  );
  if (!pvr.data) {
    return detail(name, 'unknown', unavailable(pvr.status, pvr.message));
  }
  return pvr.data.enabled
    ? detail(name, 'pass', 'Enabled')
    : detail(name, 'fail', 'Disabled on a public repository');
};

const visibilityChecks = async (ctx: CheckContext): Promise<CheckDetail[]> => {
  const forking = 'Forking disabled for non-public repository';
  if (ctx.repoData.visibility === 'public') {
    return [
      detail(forking, 'not-applicable', 'Repository is public'),
      await privateVulnerabilityReportingCheck(ctx),
    ];
  }
  if (ctx.repoData.allow_forking === undefined) {
    return [detail(forking, 'unknown', 'allow_forking not returned')];
  }
  return [
    ctx.repoData.allow_forking
      ? detail(forking, 'fail', 'Forking is allowed')
      : detail(forking, 'pass', 'Forking is disabled'),
  ];
};

export const checkSdlc1 = async (ctx: CheckContext): Promise<Evaluation> => {
  const org = ctx.repoData.owner.login;
  const checks: CheckDetail[] = [
    ctx.config.allowedOrganisations.includes(org)
      ? detail('NHS GitHub enterprise organisation', 'pass', `Hosted in ${org}`)
      : detail(
          'NHS GitHub enterprise organisation',
          'fail',
          `${org} is not one of ${ctx.config.allowedOrganisations.join(', ')}`,
        ),
    ...(await branchProtectionChecks(ctx)),
    await fileExistsCheck(ctx, 'CODEOWNERS file', [
      '.github/CODEOWNERS',
      'CODEOWNERS',
      'docs/CODEOWNERS',
    ]),
    await fileExistsCheck(ctx, 'SECURITY.md file', [
      '.github/SECURITY.md',
      'SECURITY.md',
      'docs/SECURITY.md',
    ]),
    await dependabotEnabledCheck(ctx),
    ...(await visibilityChecks(ctx)),
  ];

  return summarise(
    checks,
    'NHS GitHub enterprise with securing-repositories controls in place',
  );
};

// ---------------------------------------------------------------------------
// SDLC-2: SonarCloud
// ---------------------------------------------------------------------------

const SONAR_WAY_CONDITIONS = [
  'new_coverage',
  'new_duplicated_lines_density',
  'new_security_hotspots_reviewed',
];
const SONAR_ISSUE_CONDITIONS = [
  'new_reliability_rating',
  'new_security_rating',
  'new_maintainability_rating',
];

type SonarGate = {
  projectStatus: {
    status: string;
    conditions?: { metricKey: string; status: string }[];
  };
};

type SonarMeasures = {
  component: { measures: { metric: string; value?: string }[] };
};

const missingSonarAnalysis = (
  ctx: CheckContext,
  gate: { status: number; message?: string },
): CheckDetail => {
  const name = 'SonarCloud analysis of primary branch';
  if (gate.status === 404 && ctx.api.hasSonarToken) {
    return detail(
      name,
      'fail',
      `No SonarCloud analysis found for ${ctx.repoData.default_branch}`,
    );
  }
  const hint = ctx.api.hasSonarToken ? '' : '; provide a SonarCloud token';
  return detail(
    name,
    'unknown',
    `${unavailable(gate.status, gate.message)}${hint}`,
  );
};

const sonarWayCheck = (gate: SonarGate): CheckDetail => {
  const metrics = new Set(
    (gate.projectStatus.conditions ?? []).map((c) => c.metricKey),
  );
  const missing = SONAR_WAY_CONDITIONS.filter((m) => !metrics.has(m));
  if (
    !metrics.has('new_violations') &&
    !SONAR_ISSUE_CONDITIONS.every((m) => metrics.has(m))
  ) {
    missing.push('new_violations');
  }
  return missing.length === 0
    ? detail(
        'Sonar way quality gate conditions',
        'pass',
        'All 4 Sonar way conditions are applied',
      )
    : detail(
        'Sonar way quality gate conditions',
        'fail',
        `Quality gate is missing: ${missing.join(', ')}`,
      );
};

export const checkSdlc2 = async (ctx: CheckContext): Promise<Evaluation> => {
  const key = ctx.config.sonarProjectKey;
  if (!key) {
    return summarise(
      [
        detail(
          'SonarCloud project configured',
          'unknown',
          'No SonarCloud project key configured',
        ),
      ],
      '',
    );
  }
  const query = `projectKey=${encodeURIComponent(key)}&branch=${encodeURIComponent(ctx.repoData.default_branch)}`;
  const gate = await ctx.api.sonar<SonarGate>(
    `/api/qualitygates/project_status?${query}`,
  );
  if (!gate.data) {
    return summarise([missingSonarAnalysis(ctx, gate)], '');
  }

  const gateStatus = gate.data.projectStatus.status;
  const checks: CheckDetail[] = [
    detail(
      'Quality gate passing',
      gateStatus === 'OK' ? 'pass' : 'fail',
      `Quality gate status is ${gateStatus}`,
    ),
    sonarWayCheck(gate.data),
  ];

  const measures = await ctx.api.sonar<SonarMeasures>(
    `/api/measures/component?component=${encodeURIComponent(key)}&branch=${encodeURIComponent(ctx.repoData.default_branch)}&metricKeys=coverage`,
  );
  const coverage = measures.data?.component.measures.find(
    (m) => m.metric === 'coverage',
  )?.value;
  if (!measures.data) {
    checks.push(
      detail(
        'Unit test coverage over 50%',
        'unknown',
        unavailable(measures.status, measures.message),
      ),
    );
  } else if (coverage === undefined) {
    checks.push(
      detail(
        'Unit test coverage over 50%',
        'fail',
        'No coverage reported to SonarCloud',
      ),
    );
  } else {
    const value = Number(coverage);
    checks.push(
      detail(
        'Unit test coverage over 50%',
        value > 50 ? 'pass' : 'fail',
        `Total coverage is ${value}%`,
      ),
    );
  }
  return summarise(
    checks,
    'SonarCloud quality gate passing with coverage over 50%',
  );
};

// ---------------------------------------------------------------------------
// SDLC-3/4/5: production deployments
// ---------------------------------------------------------------------------

type Deployment = {
  id: number;
  created_at: string;
  environment: string;
  performed_via_github_app?: { slug?: string } | null;
};

type EnvironmentDeployments = {
  environment: string;
  lastSuccessfulAt?: string;
  recent: Deployment[];
};

export type ProductionEvidence =
  | { status: 'ok'; environments: EnvironmentDeployments[] }
  | { status: 'unknown'; message: string }
  | { status: 'none'; message: string };

const latestState = async (ctx: CheckContext, id: number) => {
  const statuses = await ctx.api.github<{ state: string }[]>(
    `${repoPath(ctx)}/deployments/${id}/statuses?per_page=1`,
  );
  return statuses.data?.[0]?.state;
};

export const productionEvidence = (ctx: CheckContext) =>
  memo(ctx, 'production', async (): Promise<ProductionEvidence> => {
    const environments = await ctx.api.githubPages<{ name: string }>(
      `${repoPath(ctx)}/environments`,
      (body) => (body as { environments: { name: string }[] }).environments,
    );
    if (!environments.data) {
      return {
        status: 'unknown',
        message: unavailable(environments.status, environments.message),
      };
    }
    // eslint-disable-next-line security/detect-non-literal-regexp -- pattern comes from the repository's own config
    const pattern = new RegExp(ctx.config.productionEnvironmentPattern);
    const names = environments.data
      .map((e) => e.name)
      .filter(
        (n) => pattern.test(n) && !ctx.config.ignoredEnvironments.includes(n),
      );
    if (names.length === 0) {
      return {
        status: 'none',
        message: `No GitHub environments match ${ctx.config.productionEnvironmentPattern}`,
      };
    }

    const results: EnvironmentDeployments[] = [];
    for (const environment of names) {
      const deployments = await ctx.api.github<Deployment[]>(
        `${repoPath(ctx)}/deployments?environment=${encodeURIComponent(environment)}&per_page=${MAX_DEPLOYMENTS_PER_ENVIRONMENT}`,
      );
      if (!deployments.data) {
        return {
          status: 'unknown',
          message: unavailable(deployments.status, deployments.message),
        };
      }
      const entry: EnvironmentDeployments = {
        environment,
        recent: deployments.data.filter(
          (d) => daysAgo(ctx, d.created_at) <= QUARTER_DAYS,
        ),
      };
      for (const deployment of deployments.data.slice(
        0,
        MAX_STATUS_LOOKUPS_PER_ENVIRONMENT,
      )) {
        const state = await latestState(ctx, deployment.id);
        // Successful deployments become `inactive` once superseded.
        if (state === 'success' || state === 'inactive') {
          entry.lastSuccessfulAt = deployment.created_at;
          break;
        }
      }
      results.push(entry);
    }
    return { status: 'ok', environments: results };
  });

const notDeploying = (ctx: CheckContext): Evaluation | undefined =>
  ctx.config.deploysToProduction
    ? undefined
    : {
        status: 'not-applicable',
        summary: 'Repository does not deploy to production',
        checks: [
          detail(
            'Production deployments',
            'not-applicable',
            'deploys_to_production is false',
          ),
        ],
      };

const missingProductionEvidence = (
  evidence: ProductionEvidence,
  name: string,
): Evaluation | undefined =>
  evidence.status === 'ok'
    ? undefined
    : summarise([detail(name, 'unknown', evidence.message)], '');

export const checkSdlc3 = async (ctx: CheckContext): Promise<Evaluation> => {
  const skip = notDeploying(ctx);
  if (skip) return skip;
  const evidence = await productionEvidence(ctx);
  const missing = missingProductionEvidence(
    evidence,
    'Production deployment history',
  );
  if (missing || evidence.status !== 'ok') return missing as Evaluation;

  const checks = evidence.environments.map((env) => {
    if (!env.lastSuccessfulAt) {
      return detail(env.environment, 'fail', 'No successful deployment found');
    }
    const age = Math.floor(daysAgo(ctx, env.lastSuccessfulAt));
    return detail(
      env.environment,
      age <= QUARTER_DAYS ? 'pass' : 'fail',
      `Last successful deployment ${env.lastSuccessfulAt} (${age} days ago)`,
    );
  });
  return summarise(
    checks,
    `All ${checks.length} production environment(s) deployed within ${QUARTER_DAYS} days`,
  );
};

export const checkSdlc4 = async (ctx: CheckContext): Promise<Evaluation> => {
  const skip = notDeploying(ctx);
  if (skip) return skip;
  const evidence = await productionEvidence(ctx);
  const missing = missingProductionEvidence(
    evidence,
    'Production deployment history',
  );
  if (missing || evidence.status !== 'ok') return missing as Evaluation;

  const recent = evidence.environments.flatMap((e) => e.recent);
  if (recent.length === 0) {
    return summarise(
      [
        detail(
          'Automated production deployments',
          'unknown',
          `No production deployments in the last ${QUARTER_DAYS} days to inspect`,
        ),
      ],
      '',
    );
  }
  const manual = recent.filter((d) => !d.performed_via_github_app);
  const manualIds = manual
    .map((d) => `${d.environment}#${String(d.id)}`)
    .join(', ');
  return summarise(
    [
      detail(
        'Automated production deployments',
        manual.length === 0 ? 'pass' : 'fail',
        manual.length === 0
          ? `${recent.length} production deployment(s) in the last ${QUARTER_DAYS} days were made by automation`
          : `${manual.length} of ${recent.length} production deployment(s) were not made by automation: ${manualIds}`,
      ),
    ],
    'Production deployments are made by GitHub Actions',
  );
};

type WorkflowRun = { created_at: string; event: string; path?: string };

const BUILD_EVENTS = new Set([
  'push',
  'schedule',
  'workflow_dispatch',
  'merge_group',
]);

const utcDate = (date: Date) => date.toISOString().slice(0, 10);

const dailyBuildCheck = async (
  ctx: CheckContext,
  branch: string,
): Promise<CheckDetail> => {
  const days: string[] = [];
  for (let i = 1; i <= DAILY_BUILD_WINDOW_DAYS; i += 1) {
    days.push(utcDate(new Date(ctx.now.getTime() - i * DAY_MS)));
  }
  const created = encodeURIComponent(`>=${days.at(-1)}`);
  const runs = await ctx.api.githubPages<WorkflowRun>(
    `${repoPath(ctx)}/actions/runs?branch=${branch}&status=success&created=${created}`,
    (body) => (body as { workflow_runs: WorkflowRun[] }).workflow_runs,
  );
  if (!runs.data) {
    return detail(
      'Built daily',
      'unknown',
      unavailable(runs.status, runs.message),
    );
  }
  const filters = ctx.config.buildWorkflows;
  const built = new Set(
    runs.data
      .filter((r) => BUILD_EVENTS.has(r.event))
      .filter(
        (r) => filters.length === 0 || filters.some((f) => r.path?.endsWith(f)),
      )
      .map((r) => r.created_at.slice(0, 10)),
  );
  const missingDays = days.filter((d) => !built.has(d));
  return missingDays.length === 0
    ? detail(
        'Built daily',
        'pass',
        `Successful default-branch build on each of the last ${DAILY_BUILD_WINDOW_DAYS} days`,
      )
    : detail(
        'Built daily',
        'fail',
        `No successful default-branch build on ${missingDays.join(', ')}`,
      );
};

const fortnightlyDeploymentCheck = async (
  ctx: CheckContext,
): Promise<CheckDetail> => {
  const name = 'Deployed to production at least every two weeks';
  if (!ctx.config.deploysToProduction) {
    return detail(name, 'not-applicable', 'deploys_to_production is false');
  }
  const evidence = await productionEvidence(ctx);
  if (evidence.status !== 'ok') {
    return detail(name, 'unknown', evidence.message);
  }
  const latest = evidence.environments
    .map((e) => e.lastSuccessfulAt)
    .filter((d): d is string => d !== undefined)
    .toSorted((a, b) => a.localeCompare(b))
    .at(-1);
  if (!latest) {
    return detail(name, 'fail', 'No successful production deployment found');
  }
  const age = Math.floor(daysAgo(ctx, latest));
  return detail(
    name,
    age <= FORTNIGHT_DAYS ? 'pass' : 'fail',
    `Last successful production deployment ${latest} (${age} days ago)`,
  );
};

export const checkSdlc5 = async (ctx: CheckContext): Promise<Evaluation> => {
  const branch = encodeURIComponent(ctx.repoData.default_branch);
  const since = new Date(
    ctx.now.getTime() - FORTNIGHT_DAYS * DAY_MS,
  ).toISOString();
  const commits = await ctx.api.github<unknown[]>(
    `${repoPath(ctx)}/commits?sha=${branch}&since=${encodeURIComponent(since)}&per_page=1`,
  );
  if (!commits.data) {
    return summarise(
      [
        detail(
          'Active development',
          'unknown',
          unavailable(commits.status, commits.message),
        ),
      ],
      '',
    );
  }
  if (commits.data.length === 0) {
    return {
      status: 'not-applicable',
      summary: `Not under active development (no commits to the default branch in ${FORTNIGHT_DAYS} days)`,
      checks: [
        detail(
          'Active development',
          'not-applicable',
          `No commits in the last ${FORTNIGHT_DAYS} days`,
        ),
      ],
    };
  }

  const checks = [
    await dailyBuildCheck(ctx, branch),
    await fortnightlyDeploymentCheck(ctx),
  ];
  return summarise(
    checks,
    'Built daily and deployed within the last two weeks',
  );
};

// ---------------------------------------------------------------------------
// SDLC-6: architect for flow (human judgement)
// ---------------------------------------------------------------------------

export const checkSdlc6 = async (): Promise<Evaluation> => ({
  status: 'manual',
  summary: 'Requires a reviewed assessment',
  checks: [
    detail(
      'Architect-for-flow review',
      'manual',
      'Cannot be determined automatically',
    ),
  ],
});

// ---------------------------------------------------------------------------
// SDLC-7: vulnerability management
// ---------------------------------------------------------------------------

type CodeScanningAlert = {
  created_at: string;
  rule?: { security_severity_level?: string | null };
};

const overdue = (
  ctx: CheckContext,
  alerts: { created_at: string; severity?: string | null }[],
) => {
  const { critical, high } = ctx.config.vulnerabilitySlaDays;
  const open = alerts.filter(
    (a) => a.severity === 'critical' || a.severity === 'high',
  );
  const late = open.filter(
    (a) =>
      daysAgo(ctx, a.created_at) >
      (a.severity === 'critical' ? critical : high),
  );
  return { open: open.length, late: late.length };
};

export const checkSdlc7 = async (ctx: CheckContext): Promise<Evaluation> => {
  const checks: CheckDetail[] = [];
  const { critical, high } = ctx.config.vulnerabilitySlaDays;
  const sla = `critical ${critical}d / high ${high}d`;

  const dependabot = await dependabotAlerts(ctx);
  if (dependabot.data) {
    const counts = overdue(
      ctx,
      dependabot.data.map((a) => ({
        created_at: a.created_at,
        severity: a.security_advisory?.severity,
      })),
    );
    checks.push(
      detail(
        'Dependabot critical/high alerts within SLA',
        counts.late === 0 ? 'pass' : 'fail',
        `${counts.late} overdue of ${counts.open} open critical/high alert(s) (${sla})`,
      ),
    );
  } else if (
    dependabot.status === 403 &&
    isDisabledMessage(dependabot.message)
  ) {
    checks.push(
      detail(
        'Dependabot critical/high alerts within SLA',
        'fail',
        'Dependabot alerts are disabled',
      ),
    );
  } else {
    checks.push(
      detail(
        'Dependabot critical/high alerts within SLA',
        'unknown',
        unavailable(dependabot.status, dependabot.message),
      ),
    );
  }

  const codeScanning = await ctx.api.githubPages<CodeScanningAlert>(
    `${repoPath(ctx)}/code-scanning/alerts?state=open`,
    (body) => body as CodeScanningAlert[],
  );
  if (codeScanning.data) {
    const counts = overdue(
      ctx,
      codeScanning.data.map((a) => ({
        created_at: a.created_at,
        severity: a.rule?.security_severity_level,
      })),
    );
    checks.push(
      detail(
        'Code scanning critical/high alerts within SLA',
        counts.late === 0 ? 'pass' : 'fail',
        `${counts.late} overdue of ${counts.open} open critical/high alert(s) (${sla})`,
      ),
    );
  } else if (codeScanning.status === 404) {
    checks.push(
      detail(
        'Code scanning critical/high alerts within SLA',
        'not-applicable',
        'Code scanning is not configured',
      ),
    );
  } else {
    checks.push(
      detail(
        'Code scanning critical/high alerts within SLA',
        'unknown',
        unavailable(codeScanning.status, codeScanning.message),
      ),
    );
  }
  return summarise(checks, 'No critical or high vulnerability alerts past SLA');
};

// ---------------------------------------------------------------------------
// SDLC-8: private by default
// ---------------------------------------------------------------------------

export const checkSdlc8 = async (ctx: CheckContext): Promise<Evaluation> => {
  const { visibility } = ctx.repoData;
  const justification = ctx.config.visibilityJustification;
  const name = 'Repository visibility';
  if (visibility === 'private') {
    return summarise(
      [detail(name, 'pass', 'Repository is private')],
      'Repository is private',
    );
  }
  if (visibility === 'internal') {
    return justification
      ? summarise(
          [detail(name, 'pass', `Internal: ${justification}`)],
          'Internal with a recorded enterprise need',
        )
      : {
          status: 'manual',
          summary:
            'Internal repository needs a recorded enterprise need (visibility_justification)',
          checks: [
            detail(name, 'manual', 'Internal without a recorded justification'),
          ],
        };
  }
  return justification
    ? summarise(
        [detail(name, 'pass', `Public: ${justification}`)],
        'Public with recorded Engineering Board approval',
      )
    : summarise(
        [
          detail(
            name,
            'fail',
            'Public without recorded Engineering Board approval (visibility_justification)',
          ),
        ],
        '',
      );
};

export const CHECKS: Record<
  RedLineId,
  (ctx: CheckContext) => Promise<Evaluation>
> = {
  'SDLC-1': checkSdlc1,
  'SDLC-2': checkSdlc2,
  'SDLC-3': checkSdlc3,
  'SDLC-4': checkSdlc4,
  'SDLC-5': checkSdlc5,
  'SDLC-6': checkSdlc6,
  'SDLC-7': checkSdlc7,
  'SDLC-8': checkSdlc8,
};
