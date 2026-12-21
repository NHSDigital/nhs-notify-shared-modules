import { readFile } from 'node:fs/promises';

import { parse } from 'yaml';

import type {
  Assessment,
  AssessmentStatus,
  RedLineId,
  RedLinesConfig,
} from 'src/types';

export const DEFAULT_CONFIG: RedLinesConfig = {
  allowedOrganisations: ['NHSDigital'],
  deploysToProduction: true,
  productionEnvironmentPattern: '(^|-)prod(uction)?$',
  ignoredEnvironments: [],
  buildWorkflows: [],
  vulnerabilitySlaDays: { critical: 14, high: 30 },
  assessmentMaxAgeDays: 183,
  notApplicable: {},
  assessments: {},
};

const RED_LINE_IDS = new Set<string>([
  'SDLC-1',
  'SDLC-2',
  'SDLC-3',
  'SDLC-4',
  'SDLC-5',
  'SDLC-6',
  'SDLC-7',
  'SDLC-8',
]);

const ASSESSMENT_STATUSES = new Set<string>([
  'Compliant',
  'NonCompliant',
  'NotApplicable',
  'MoreClarityNeeded',
]);

export class ConfigError extends Error {}

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringList = (value: unknown, key: string): string[] => {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new ConfigError(`${key} must be a list of strings`);
  }
  return value as string[];
};

const nonEmptyString = (value: unknown, key: string): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${key} must be a non-empty string`);
  }
  return value.trim();
};

const positiveNumber = (value: unknown, key: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ConfigError(`${key} must be a positive number`);
  }
  return value;
};

const redLineId = (value: string, key: string): RedLineId => {
  if (!RED_LINE_IDS.has(value)) {
    throw new ConfigError(`${key}: unknown red line "${value}"`);
  }
  return value as RedLineId;
};

const isoDate = (value: unknown, key: string): string => {
  // YAML parses unquoted dates as strings with the default schema we use.
  const text = nonEmptyString(value, key);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    Number.isNaN(Date.parse(`${text}T00:00:00Z`))
  ) {
    throw new ConfigError(`${key} must be a date in YYYY-MM-DD format`);
  }
  return text;
};

const parseAssessment = (value: unknown, key: string): Assessment => {
  if (!isObject(value)) {
    throw new ConfigError(`${key} must be a mapping`);
  }
  const status = nonEmptyString(value.status, `${key}.status`);
  if (!ASSESSMENT_STATUSES.has(status)) {
    throw new ConfigError(
      `${key}.status must be one of ${[...ASSESSMENT_STATUSES].join(', ')}`,
    );
  }
  const assessment: Assessment = {
    status: status as AssessmentStatus,
    assessedBy: nonEmptyString(value.assessed_by, `${key}.assessed_by`),
    assessedOn: isoDate(value.assessed_on, `${key}.assessed_on`),
  };
  if (value.evidence !== undefined) {
    assessment.evidence = nonEmptyString(value.evidence, `${key}.evidence`);
  }
  if (value.notes !== undefined) {
    assessment.notes = nonEmptyString(value.notes, `${key}.notes`);
  }
  return assessment;
};

const validPattern = (value: unknown, key: string) => {
  const pattern = nonEmptyString(value, key);
  try {
    // eslint-disable-next-line security/detect-non-literal-regexp -- pattern comes from the repository's own config
    return new RegExp(pattern).source;
  } catch {
    throw new ConfigError(`${key} is not a valid regular expression`);
  }
};

const mapping = (value: unknown, message: string) => {
  if (!isObject(value)) {
    throw new ConfigError(message);
  }
  return value;
};

const slaDays = (value: unknown) => {
  const sla = mapping(value, 'vulnerability_sla_days must be a mapping');
  const days = { ...DEFAULT_CONFIG.vulnerabilitySlaDays };
  for (const severity of ['critical', 'high'] as const) {
    if (sla[severity] !== undefined) {
      days[severity] = positiveNumber(
        sla[severity],
        `vulnerability_sla_days.${severity}`,
      );
    }
  }
  return days;
};

const perRedLine = <T>(
  value: unknown,
  key: string,
  description: string,
  parseValue: (entry: unknown, path: string) => T,
) =>
  Object.fromEntries(
    Object.entries(
      mapping(value, `${key} must be a mapping of red line to ${description}`),
    ).map(([id, entry]) => [
      redLineId(id, key),
      parseValue(entry, `${key}.${id}`),
    ]),
  ) as Partial<Record<RedLineId, T>>;

type FieldParser = (value: unknown) => Partial<RedLinesConfig>;

/** One parser per supported config key; each validates its value and returns the settings it controls. */
const FIELDS: Record<string, FieldParser> = {
  allowed_organisations: (value) => ({
    allowedOrganisations: stringList(value, 'allowed_organisations'),
  }),
  deploys_to_production: (value) => {
    if (typeof value !== 'boolean') {
      throw new ConfigError('deploys_to_production must be true or false');
    }
    return { deploysToProduction: value };
  },
  production_environment_pattern: (value) => ({
    productionEnvironmentPattern: validPattern(
      value,
      'production_environment_pattern',
    ),
  }),
  ignored_environments: (value) => ({
    ignoredEnvironments: stringList(value, 'ignored_environments'),
  }),
  sonar_project_key: (value) => ({
    sonarProjectKey: nonEmptyString(value, 'sonar_project_key'),
  }),
  build_workflows: (value) => ({
    buildWorkflows: stringList(value, 'build_workflows'),
  }),
  vulnerability_sla_days: (value) => ({ vulnerabilitySlaDays: slaDays(value) }),
  assessment_max_age_days: (value) => ({
    assessmentMaxAgeDays: positiveNumber(value, 'assessment_max_age_days'),
  }),
  visibility_justification: (value) => ({
    visibilityJustification: nonEmptyString(value, 'visibility_justification'),
  }),
  not_applicable: (value) => ({
    notApplicable: perRedLine(
      value,
      'not_applicable',
      'reason',
      nonEmptyString,
    ),
  }),
  assessments: (value) => ({
    assessments: perRedLine(
      value,
      'assessments',
      'assessment',
      parseAssessment,
    ),
  }),
};

export const parseConfig = (text: string): RedLinesConfig => {
  const raw: unknown = parse(text, { schema: 'core' }) ?? {};
  if (!isObject(raw)) {
    throw new ConfigError('red lines config must be a mapping');
  }
  const settings = Object.entries(raw).map(([key, value]) => {
    const field = Object.hasOwn(FIELDS, key) ? FIELDS[key] : undefined;
    if (!field) {
      throw new ConfigError(`unknown config key "${key}"`);
    }
    return field(value);
  });
  return Object.assign(
    {
      ...DEFAULT_CONFIG,
      vulnerabilitySlaDays: { ...DEFAULT_CONFIG.vulnerabilitySlaDays },
      notApplicable: {},
      assessments: {},
    },
    ...settings,
  );
};

export const loadConfig = async (filePath: string): Promise<RedLinesConfig> => {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return parseConfig('');
    }
    throw error;
  }
  return parseConfig(text);
};
