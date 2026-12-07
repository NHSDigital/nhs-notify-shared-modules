import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
    throw error;
  }
  return undefined;
}

async function findBuildFiles(directory: string): Promise<string[]> {
  const entries =
    (await readdir(directory, { withFileTypes: true }).catch(ignoreMissing)) ??
    [];
  const files: string[] = [];

  // Compare each path component in UTF-8 order, independent of the runner locale.
  entries.sort((left, right) =>
    Buffer.from(left.name).compare(Buffer.from(right.name))
  );
  for (const entry of entries) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findBuildFiles(file)));
    } else if (
      entry.isFile() ||
      (entry.isSymbolicLink() &&
        (await stat(file).catch(ignoreMissing))?.isFile())
    ) {
      files.push(file);
    }
  }

  return files;
}

async function writeZip(
  destination: string,
  source: string,
  files: string[]
): Promise<void> {
  // Use the same DOS timestamp and entry metadata as the existing Lambda ZIPs.
  const zip = new ZipWriter(new Uint8ArrayWriter(), {
    lastModDate: new Date(1980, 0, 1),
    useWebWorkers: false,
    // Use the bundled zlib so the ZIP bytes do not depend on Node's zlib build.
    useCompressionStream: false,
    extendedTimestamp: false,
    dataDescriptor: false,
    versionMadeBy: 20,
  });

  for (const file of files) {
    const name = relative(source, file).split(sep).join('/');
    const { mode } = await stat(file);
    await zip.add(name, new Uint8ArrayReader(await readFile(file)), {
      unixMode: (mode & 0o111) !== 0 ? 0o100755 : 0o100644,
      useUnicodeFileNames: Buffer.byteLength(name) !== name.length,
    });
  }

  await writeFile(destination, await zip.close());
}

async function main(): Promise<void> {
  const {
    values: { bundle, commit, source },
  } = parseArgs({
    options: {
      bundle: { type: 'string' },
      commit: { type: 'string' },
      source: { type: 'string', default: '.' },
    },
  });
  if (bundle && !commit) {
    throw new Error('--bundle requires --commit');
  }

  const lambdas = join(source, 'lambdas');
  const packages: string[] = [];
  for (const name of (await readdir(lambdas)).sort()) {
    const workspace = join(lambdas, name);
    const packageJson = await readFile(
      join(workspace, 'package.json'),
      'utf8'
    ).catch(ignoreMissing);
    if (packageJson === undefined) continue;

    const { scripts = {} } = JSON.parse(packageJson) as {
      scripts?: Record<string, string>;
    };
    if (!Object.hasOwn(scripts, 'build:archive')) continue;

    if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(name)) {
      throw new Error(`Unsupported Lambda folder name: ${name}`);
    }

    const dist = join(workspace, 'dist');
    const destination = join(dist, `${name}.zip`);
    const files = (await findBuildFiles(dist)).filter(
      (file) => file !== destination
    );
    if (files.length === 0) {
      throw new Error(
        `${dist} contains no build outputs. Run the Lambda build first.`
      );
    }

    await writeZip(destination, dist, files);
    packages.push(destination);
  }

  if (packages.length === 0) {
    throw new Error('No Lambda workspaces declare build:archive.');
  }

  if (bundle) {
    await mkdir(bundle, { recursive: true });
    const checksums: Record<string, string> = {};
    for (const file of packages) {
      const name = basename(file);
      await copyFile(file, join(bundle, name));
      checksums[name] = createHash('sha256')
        .update(await readFile(file))
        .digest('hex');
    }
    const manifest = { schemaVersion: 1, commit, checksums, images: {} };
    await writeFile(
      join(bundle, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
