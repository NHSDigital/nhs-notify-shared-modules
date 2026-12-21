export type RedLineId =
  | 'SDLC-1'
  | 'SDLC-2'
  | 'SDLC-3'
  | 'SDLC-4'
  | 'SDLC-5'
  | 'SDLC-6'
  | 'SDLC-7'
  | 'SDLC-8';

/**
 * Result of the automated evidence for a red line or one of its sub-checks.
 * `unknown` means the evidence could not be collected (missing permission,
 * API error or no data) and must never be read as a pass.
 */
export type EvidenceStatus =
  'pass' | 'fail' | 'unknown' | 'not-applicable' | 'manual';

/** Reviewed assessment statuses, aligned with the Engineering red-line assessment model. */
export type AssessmentStatus =
  'Compliant' | 'NonCompliant' | 'NotApplicable' | 'MoreClarityNeeded';

export type CheckDetail = {
  name: string;
  status: EvidenceStatus;
  message: string;
  reference?: string;
};

export type Assessment = {
  status: AssessmentStatus;
  assessedBy: string;
  assessedOn: string;
  evidence?: string;
  notes?: string;
};

export type DisplayStatus =
  | 'pass'
  | 'fail'
  | 'unknown'
  | 'not-applicable'
  | 'needs-review'
  | 'compliant'
  | 'non-compliant'
  | 'clarity-needed'
  | 'stale';

export type RedLineResult = {
  id: RedLineId;
  title: string;
  evidence: EvidenceStatus;
  summary: string;
  checks: CheckDetail[];
  assessment?: Assessment;
  assessmentStale?: boolean;
  display: DisplayStatus;
};

export type RedLineReport = {
  schemaVersion: 1;
  ruleVersion: string;
  repository: string;
  defaultBranch: string;
  generatedAt: string;
  runUrl?: string;
  results: RedLineResult[];
};

export type RedLinesConfig = {
  visibilityJustification?: string;
  allowedOrganisations: string[];
  deploysToProduction: boolean;
  productionEnvironmentPattern: string;
  ignoredEnvironments: string[];
  sonarProjectKey?: string;
  buildWorkflows: string[];
  vulnerabilitySlaDays: { critical: number; high: number };
  assessmentMaxAgeDays: number;
  notApplicable: Partial<Record<RedLineId, string>>;
  assessments: Partial<Record<RedLineId, Assessment>>;
};
