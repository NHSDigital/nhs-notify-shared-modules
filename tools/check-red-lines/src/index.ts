import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { createApi } from 'src/api';
import { loadConfig } from 'src/config';
import { evaluate } from 'src/evaluate';
import {
  overall,
  renderReadmeBlock,
  renderStepSummary,
  updateReadme,
} from 'src/render';

const parseCliArgs = (argv: string[]) => {
  const { values } = parseArgs({
    args: argv,
    options: {
      repository: { type: 'string' },
      config: { type: 'string', default: '.github/red-lines.yaml' },
      readme: { type: 'string', default: 'README.md' },
      'update-readme': { type: 'boolean', default: false },
      output: { type: 'string', default: '.reports/red-lines/red-lines.json' },
      'sonar-project-key': { type: 'string' },
      'workflow-url': { type: 'string' },
      'run-url': { type: 'string' },
      'fail-on-non-compliance': { type: 'boolean', default: false },
    },
  });
  const repository = values.repository ?? process.env.GITHUB_REPOSITORY;
  if (!repository) {
    throw new Error('--repository or GITHUB_REPOSITORY is required');
  }
  return { ...values, repository };
};

export const run = async (argv: string[]): Promise<number> => {
  const options = parseCliArgs(argv);
  const githubToken = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (!githubToken) {
    throw new Error('GITHUB_TOKEN is required');
  }

  const config = await loadConfig(path.resolve(options.config));
  if (options['sonar-project-key']) {
    config.sonarProjectKey = options['sonar-project-key'];
  }

  const api = createApi({
    githubApiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com',
    githubToken,
    sonarUrl: process.env.SONAR_URL ?? 'https://sonarcloud.io',
    sonarToken: process.env.SONAR_TOKEN || undefined,
  });

  const report = await evaluate({
    api,
    repository: options.repository,
    config,
    runUrl: options['run-url'],
  });

  const output = path.resolve(options.output);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, undefined, 2)}\n`, 'utf8');

  const summary = renderStepSummary(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, 'utf8');
  }
  for (const result of report.results) {
    console.log(`${result.id} ${result.display.padEnd(15)} ${result.summary}`);
  }

  if (options['update-readme']) {
    const readmePath = path.resolve(options.readme);
    const readme = await readFile(readmePath, 'utf8');
    const updated = updateReadme(
      readme,
      renderReadmeBlock(report, options['workflow-url']),
    );
    if (updated !== readme) {
      await writeFile(readmePath, updated, 'utf8');
      console.log(`Updated ${options.readme}`);
    }
  }

  const { met, total } = overall(report);
  console.log(
    `${met}/${total} red lines met. Evidence written to ${options.output}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `met=${met}\ntotal=${total}\nreport=${output}\n`,
      'utf8',
    );
  }

  const failing = report.results.some(
    (r) => r.display === 'fail' || r.display === 'non-compliant',
  );
  return options['fail-on-non-compliance'] && failing ? 1 : 0;
};

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: Error) => {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  },
);
