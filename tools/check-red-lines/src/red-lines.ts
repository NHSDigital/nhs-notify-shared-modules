import type { RedLineId } from 'src/types';

export const RED_LINES_URL =
  'https://nhs.sharepoint.com/sites/X26_EngineeringCOE/SitePages/Red-lines.aspx';

/** Bump when the evaluation rules change so stored evidence can be traced to the rules used. */
export const RULE_VERSION = '1.0.0';

export type RedLineDefinition = {
  id: RedLineId;
  title: string;
  statement: string;
};

export const RED_LINES: RedLineDefinition[] = [
  {
    id: 'SDLC-1',
    title: 'NHS GitHub enterprise and secure repository configuration',
    statement:
      'All code must use the NHS GitHub enterprise for version control and comply with the securing-repositories configuration rules.',
  },
  {
    id: 'SDLC-2',
    title: 'SonarCloud quality gate and over 50% unit test coverage',
    statement:
      'Builds of the primary branch must use SonarCloud, comply with the 4 Sonar way quality gate conditions, and have total unit test coverage over 50%.',
  },
  {
    id: 'SDLC-3',
    title: 'Production deployed at least once a quarter',
    statement:
      'All production services must be built and deployed to production at least once a quarter, even if there is no code change in that period.',
  },
  {
    id: 'SDLC-4',
    title: 'Automated production deployments',
    statement: 'All planned deployments to production must be automated.',
  },
  {
    id: 'SDLC-5',
    title: 'Built daily and deployed at least every two weeks',
    statement:
      'Services under active development must be built daily and deployed at least every two weeks (outside of change freeze windows).',
  },
  {
    id: 'SDLC-6',
    title: 'Architect for flow',
    statement:
      'Functional changes for an identifiable bounded context must be delivered in a loosely-coupled, independently-deployable component specific to that bounded context.',
  },
  {
    id: 'SDLC-7',
    title: 'Vulnerability management',
    statement:
      'Vulnerabilities must be remediated within the timescales of the Vulnerability and Patch Management Standard.',
  },
  {
    id: 'SDLC-8',
    title: 'Private by default',
    statement:
      'Repositories must be private by default, internal only with a legitimate enterprise need, and public only with Engineering Board approval.',
  },
];
