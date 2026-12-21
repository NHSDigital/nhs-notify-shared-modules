import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ConfigError,
  DEFAULT_CONFIG,
  loadConfig,
  parseConfig,
} from 'src/config';

describe('parseConfig', () => {
  it('returns defaults for an empty file', () => {
    expect(parseConfig('')).toEqual(DEFAULT_CONFIG);
  });

  it('parses every supported setting', () => {
    const config = parseConfig(`
allowed_organisations: [NHSDigital, nhs-england-tools]
deploys_to_production: false
production_environment_pattern: "-live$"
ignored_environments: [legacy-live]
sonar_project_key: NHSDigital_repo
build_workflows: [cicd-1-pull-request.yaml]
vulnerability_sla_days: { critical: 7 }
assessment_max_age_days: 90
visibility_justification: Shared across NHS Notify teams
not_applicable:
  SDLC-3: Library released by tag
assessments:
  SDLC-6:
    status: Compliant
    assessed_by: Jane Doe
    assessed_on: 2026-12-01
    evidence: https://example.test/review
    notes: Reviewed at TDA
`);
    expect(config).toEqual({
      ...DEFAULT_CONFIG,
      allowedOrganisations: ['NHSDigital', 'nhs-england-tools'],
      deploysToProduction: false,
      productionEnvironmentPattern: '-live$',
      ignoredEnvironments: ['legacy-live'],
      sonarProjectKey: 'NHSDigital_repo',
      buildWorkflows: ['cicd-1-pull-request.yaml'],
      vulnerabilitySlaDays: { critical: 7, high: 30 },
      assessmentMaxAgeDays: 90,
      visibilityJustification: 'Shared across NHS Notify teams',
      notApplicable: { 'SDLC-3': 'Library released by tag' },
      assessments: {
        'SDLC-6': {
          status: 'Compliant',
          assessedBy: 'Jane Doe',
          assessedOn: '2026-12-01',
          evidence: 'https://example.test/review',
          notes: 'Reviewed at TDA',
        },
      },
    });
  });

  it.each([
    ['unknown: true', 'unknown config key "unknown"'],
    [
      'not_applicable: { SDLC-9: x }',
      'not_applicable: unknown red line "SDLC-9"',
    ],
    [
      'production_environment_pattern: "("',
      'production_environment_pattern is not a valid regular expression',
    ],
    [
      'deploys_to_production: "no"',
      'deploys_to_production must be true or false',
    ],
    [
      'assessments: { SDLC-6: { status: Fine, assessed_by: a, assessed_on: 2026-01-01 } }',
      'assessments.SDLC-6.status must be one of',
    ],
    [
      'assessments: { SDLC-6: { status: Compliant, assessed_by: a, assessed_on: 01/01/2026 } }',
      'assessments.SDLC-6.assessed_on must be a date',
    ],
    [
      'vulnerability_sla_days: { high: 0 }',
      'vulnerability_sla_days.high must be a positive number',
    ],
    ['- a list', 'red lines config must be a mapping'],
  ])('rejects %s', (yaml, message) => {
    expect(() => parseConfig(yaml)).toThrow(ConfigError);
    expect(() => parseConfig(yaml)).toThrow(message);
  });
});

describe('loadConfig', () => {
  it('uses defaults when the file does not exist and parses it when it does', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'red-lines-'));
    expect(await loadConfig(path.join(dir, 'missing.yaml'))).toEqual(
      DEFAULT_CONFIG,
    );
    const file = path.join(dir, 'red-lines.yaml');
    await writeFile(file, 'deploys_to_production: false\n');
    await expect(loadConfig(file)).resolves.toMatchObject({
      deploysToProduction: false,
    });
  });
});
