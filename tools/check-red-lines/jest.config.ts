import type { Config } from 'jest';

const jestConfig: Config = {
  preset: 'ts-jest',
  clearMocks: true,
  silent: true,
  collectCoverage: true,
  coverageDirectory: './.reports/unit/coverage',
  coverageProvider: 'v8',
  coveragePathIgnorePatterns: ['/__tests__/', '/node_modules/', 'src/index.ts'],
  transform: { '^.+\\.ts$': 'ts-jest' },
  testPathIgnorePatterns: ['.build'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  testEnvironment: 'node',
  moduleNameMapper: {
    '^src/(.*)$': '<rootDir>/src/$1',
  },
  coverageThreshold: {
    global: {
      branches: 85,
      functions: 90,
      lines: 90,
      statements: 90,
    },
  },
};

export default jestConfig;
