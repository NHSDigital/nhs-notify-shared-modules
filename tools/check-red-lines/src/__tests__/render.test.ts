import {
  END_MARKER,
  START_MARKER,
  badgeUrl,
  renderReadmeBlock,
  renderStepSummary,
  updateReadme,
} from 'src/render';
import { RED_LINES } from 'src/red-lines';
import type { DisplayStatus, RedLineReport } from 'src/types';

const report = (displays: DisplayStatus[]): RedLineReport => ({
  schemaVersion: 1,
  ruleVersion: '1.0.0',
  repository: 'NHSDigital/repo',
  defaultBranch: 'main',
  generatedAt: '2026-12-21T12:00:00.000Z',
  results: RED_LINES.map((definition, index) => ({
    id: definition.id,
    title: definition.title,
    evidence: 'pass',
    summary: `Summary | ${definition.id}`,
    checks: [{ name: 'Check', status: 'pass', message: 'ok' }],
    display: displays[index] ?? 'pass',
  })),
});

describe('badgeUrl', () => {
  it('escapes dashes, underscores, spaces and slashes for shields.io static badges', () => {
    expect(badgeUrl('SDLC-1', 'n/a', 'blue')).toBe(
      'https://img.shields.io/badge/SDLC--1-n%2Fa-blue',
    );
    expect(badgeUrl('SDLC red lines', '8/8 met', 'brightgreen')).toBe(
      'https://img.shields.io/badge/SDLC_red_lines-8%2F8_met-brightgreen',
    );
    expect(badgeUrl('a_b', 'x', 'red')).toBe(
      'https://img.shields.io/badge/a__b-x-red',
    );
  });
});

describe('renderReadmeBlock', () => {
  it('renders a row for all eight red lines and an overall badge', () => {
    const block = renderReadmeBlock(
      report(['pass', 'fail', 'unknown', 'not-applicable']),
      'https://example.test/wf',
    );
    expect(block.startsWith(START_MARKER)).toBe(true);
    expect(block.endsWith(END_MARKER)).toBe(true);
    expect(block.match(/^\| SDLC-\d/gm)).toHaveLength(8);
    expect(block).toContain('SDLC_red_lines-6%2F8_met-red');
    expect(block).toContain(
      '![SDLC-3: no evidence](https://img.shields.io/badge/SDLC--3-no_evidence-lightgrey)',
    );
    expect(block).toContain(String.raw`Summary \| SDLC-1`);
    expect(block).toContain('[red lines workflow](https://example.test/wf)');
  });

  it('shows the reviewed assessment and staleness next to the evidence', () => {
    const r = report(['stale']);
    r.results[0].assessment = {
      status: 'Compliant',
      assessedBy: 'Jane',
      assessedOn: '2026-01-01',
      evidence: 'https://example.test/a',
    };
    r.results[0].assessmentStale = true;
    expect(renderReadmeBlock(r)).toContain(
      '[Reviewed Compliant by Jane on 2026-01-01 (stale)](https://example.test/a)',
    );
  });
});

describe('updateReadme', () => {
  it('replaces an existing block in place', () => {
    const readme = `# Title\n\nIntro\n\n${START_MARKER}\nold\n${END_MARKER}\n\n## Next\n`;
    expect(updateReadme(readme, `${START_MARKER}\nnew\n${END_MARKER}`)).toBe(
      `# Title\n\nIntro\n\n${START_MARKER}\nnew\n${END_MARKER}\n\n## Next\n`,
    );
  });

  it('inserts the block after the title and existing badges', () => {
    const readme =
      '# Title\n\n[![CI](ci.svg)](ci)\n![Q](q.svg)\n\nIntro text\n';
    expect(updateReadme(readme, 'BLOCK')).toBe(
      '# Title\n\n[![CI](ci.svg)](ci)\n![Q](q.svg)\n\nBLOCK\n\nIntro text\n',
    );
  });

  it('appends the block when there is no title', () => {
    expect(updateReadme('Some text\n', 'BLOCK')).toBe('Some text\n\nBLOCK\n');
  });
});

describe('renderStepSummary', () => {
  it('lists every sub-check and any reviewed assessment', () => {
    const r = report([]);
    r.results[5].assessment = {
      status: 'MoreClarityNeeded',
      assessedBy: 'Jane',
      assessedOn: '2026-12-01',
      notes: 'Pending TDA',
    };
    const summary = renderStepSummary(r);
    expect(summary).toContain('8 of 8 met');
    expect(summary).toContain(
      'Reviewed assessment: **MoreClarityNeeded** by Jane on 2026-12-01 - Pending TDA',
    );
  });
});
