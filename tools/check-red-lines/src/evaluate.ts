import type { Api } from 'src/api';
import {
  CHECKS,
  type CheckContext,
  type Evaluation,
  type RepoData,
} from 'src/checks';
import { RED_LINES, RULE_VERSION } from 'src/red-lines';
import type {
  Assessment,
  DisplayStatus,
  RedLineReport,
  RedLineResult,
  RedLinesConfig,
} from 'src/types';

const DAY_MS = 24 * 60 * 60 * 1000;

const ASSESSMENT_DISPLAY: Record<Assessment['status'], DisplayStatus> = {
  Compliant: 'compliant',
  NonCompliant: 'non-compliant',
  NotApplicable: 'not-applicable',
  MoreClarityNeeded: 'clarity-needed',
};

/**
 * Automated pass/fail is always shown as observed. A reviewed assessment is only
 * used where automation cannot decide (unknown or manual), so evidence never
 * silently overrides a decision and a decision never hides a failing check.
 */
export const displayStatus = (
  evaluation: Evaluation,
  assessment: Assessment | undefined,
  stale: boolean,
): DisplayStatus => {
  if (
    evaluation.status === 'pass' ||
    evaluation.status === 'fail' ||
    evaluation.status === 'not-applicable'
  ) {
    return evaluation.status;
  }
  if (!assessment) {
    return evaluation.status === 'manual' ? 'needs-review' : 'unknown';
  }
  return stale ? 'stale' : ASSESSMENT_DISPLAY[assessment.status];
};

export const isStale = (
  assessment: Assessment,
  maxAgeDays: number,
  now: Date,
) =>
  (now.getTime() - Date.parse(`${assessment.assessedOn}T00:00:00Z`)) / DAY_MS >
  maxAgeDays;

const safely = async (run: () => Promise<Evaluation>): Promise<Evaluation> => {
  try {
    return await run();
  } catch (error) {
    return {
      status: 'unknown',
      summary: 'Check errored',
      checks: [
        {
          name: 'Check execution',
          status: 'unknown',
          message: (error as Error).message,
        },
      ],
    };
  }
};

export type EvaluateOptions = {
  api: Api;
  repository: string;
  config: RedLinesConfig;
  now?: Date;
  runUrl?: string;
};

export const evaluate = async (
  options: EvaluateOptions,
): Promise<RedLineReport> => {
  const [owner, repo] = options.repository.split('/');
  if (!owner || !repo) {
    throw new Error(
      `Repository must be in owner/name form, got "${options.repository}"`,
    );
  }
  const repoResponse = await options.api.github<RepoData>(
    `/repos/${owner}/${repo}`,
  );
  if (!repoResponse.data) {
    throw new Error(
      `Unable to read repository ${options.repository} (HTTP ${repoResponse.status}: ${repoResponse.message ?? ''})`,
    );
  }
  const now = options.now ?? new Date();
  const ctx: CheckContext = {
    api: options.api,
    owner,
    repo,
    repoData: repoResponse.data,
    config: options.config,
    now,
    cache: new Map(),
  };

  const results: RedLineResult[] = [];
  for (const definition of RED_LINES) {
    const reason = options.config.notApplicable[definition.id];
    const evaluation: Evaluation = reason
      ? {
          status: 'not-applicable',
          summary: reason,
          checks: [
            {
              name: 'Applicability',
              status: 'not-applicable',
              message: reason,
            },
          ],
        }
      : await safely(() => CHECKS[definition.id](ctx));
    const assessment = options.config.assessments[definition.id];
    const stale = assessment
      ? isStale(assessment, options.config.assessmentMaxAgeDays, now)
      : false;
    const result: RedLineResult = {
      id: definition.id,
      title: definition.title,
      evidence: evaluation.status,
      summary: evaluation.summary,
      checks: evaluation.checks,
      display: displayStatus(evaluation, assessment, stale),
    };
    if (assessment) {
      result.assessment = assessment;
      result.assessmentStale = stale;
    }
    results.push(result);
  }

  const report: RedLineReport = {
    schemaVersion: 1,
    ruleVersion: RULE_VERSION,
    repository: `${owner}/${repo}`,
    defaultBranch: repoResponse.data.default_branch,
    generatedAt: now.toISOString(),
    results,
  };
  if (options.runUrl) {
    report.runUrl = options.runUrl;
  }
  return report;
};
