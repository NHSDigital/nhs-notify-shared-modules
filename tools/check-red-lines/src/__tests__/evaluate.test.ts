import { displayStatus, evaluate, isStale } from 'src/evaluate';
import type { Evaluation } from 'src/checks';
import { DEFAULT_CONFIG } from 'src/config';
import type { Assessment } from 'src/types';

import { NOW, fakeApi, ok, repoData } from 'src/__tests__/helpers';

const evaluation = (status: Evaluation['status']): Evaluation => ({
  status,
  summary: '',
  checks: [],
});
const assessment = (
  status: Assessment['status'],
  assessedOn = '2026-12-01',
): Assessment => ({
  status,
  assessedBy: 'Jane',
  assessedOn,
});

describe('displayStatus', () => {
  it('never lets an assessment override automated pass or fail', () => {
    expect(
      displayStatus(evaluation('fail'), assessment('Compliant'), false),
    ).toBe('fail');
    expect(
      displayStatus(evaluation('pass'), assessment('NonCompliant'), false),
    ).toBe('pass');
  });

  it('uses the assessment where automation cannot decide', () => {
    expect(
      displayStatus(evaluation('manual'), assessment('Compliant'), false),
    ).toBe('compliant');
    expect(
      displayStatus(
        evaluation('unknown'),
        assessment('MoreClarityNeeded'),
        false,
      ),
    ).toBe('clarity-needed');
    expect(
      displayStatus(evaluation('manual'), assessment('Compliant'), true),
    ).toBe('stale');
  });

  it('flags missing evidence and missing reviews', () => {
    expect(displayStatus(evaluation('manual'), undefined, false)).toBe(
      'needs-review',
    );
    expect(displayStatus(evaluation('unknown'), undefined, false)).toBe(
      'unknown',
    );
  });
});

describe('isStale', () => {
  it('compares the assessment date with the maximum age', () => {
    expect(isStale(assessment('Compliant', '2026-06-01'), 183, NOW)).toBe(true);
    expect(isStale(assessment('Compliant', '2026-12-01'), 183, NOW)).toBe(
      false,
    );
  });
});

describe('evaluate', () => {
  it('produces all eight results, skipping not-applicable checks and recording assessments', async () => {
    const api = fakeApi({
      '/repos/NHSDigital/repo': ok(repoData()),
      '/repos/NHSDigital/repo/commits': ok([]),
    });
    const report = await evaluate({
      api,
      repository: 'NHSDigital/repo',
      now: NOW,
      runUrl: 'https://example.test/run',
      config: {
        ...DEFAULT_CONFIG,
        deploysToProduction: false,
        notApplicable: { 'SDLC-2': 'No code to analyse' },
        assessments: { 'SDLC-6': assessment('Compliant') },
      },
    });

    expect(report.results.map((r) => [r.id, r.display])).toEqual([
      ['SDLC-1', 'fail'],
      ['SDLC-2', 'not-applicable'],
      ['SDLC-3', 'not-applicable'],
      ['SDLC-4', 'not-applicable'],
      ['SDLC-5', 'not-applicable'],
      ['SDLC-6', 'compliant'],
      ['SDLC-7', 'unknown'],
      ['SDLC-8', 'pass'],
    ]);
    expect(report.runUrl).toBe('https://example.test/run');
    expect(report.results[5].assessmentStale).toBe(false);
    expect(api.calls.some((c) => c.includes('qualitygates'))).toBe(false);
  });

  it('records an erroring check as unknown rather than failing the run', async () => {
    const api = fakeApi({ '/repos/NHSDigital/repo': ok(repoData()) });
    api.sonar = async () => {
      throw new Error('boom');
    };
    const report = await evaluate({
      api,
      repository: 'NHSDigital/repo',
      now: NOW,
      config: { ...DEFAULT_CONFIG, sonarProjectKey: 'key' },
    });
    expect(report.results[1]).toMatchObject({
      evidence: 'unknown',
      summary: 'Check errored',
    });
  });

  it('rejects an invalid or unreadable repository', async () => {
    await expect(
      evaluate({ api: fakeApi({}), repository: 'bad', config: DEFAULT_CONFIG }),
    ).rejects.toThrow('owner/name');
    await expect(
      evaluate({
        api: fakeApi({}),
        repository: 'NHSDigital/repo',
        config: DEFAULT_CONFIG,
      }),
    ).rejects.toThrow('Unable to read repository NHSDigital/repo (HTTP 404');
  });
});
