import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/** The repository root: this file lives in `tools/`. */
const root = fileURLToPath(new URL('..', import.meta.url));

/** Build output, installed packages and the generated Prisma client are not sources. */
const NOT_SOURCE = /(node_modules|[\\/]dist[\\/]|[\\/]generated[\\/]|\.git[\\/])/;

async function typescriptFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (NOT_SOURCE.test(path)) {
      continue;
    }
    if (entry.isDirectory()) {
      files.push(...(await typescriptFiles(path)));
    } else if (entry.name.endsWith('.ts')) {
      files.push(path);
    }
  }
  return files;
}

/** Every key defined in `.env.example`. */
async function documentedVariables() {
  const text = await readFile(join(root, '.env.example'), 'utf8');
  return new Set([...text.matchAll(/^([A-Z0-9_]+)=/gm)].map((match) => match[1]));
}

/**
 * The example file is the one place an operator looks. A setting that only exists in the code is
 * invisible until something fails at three in the morning, so the two tests below keep it complete.
 */
describe('environment documentation', () => {
  it('documents every variable the API and the shared package read by name', async () => {
    const documented = await documentedVariables();
    const missing = [];

    for (const directory of ['apps/api/src', 'packages/shared/src']) {
      for (const file of await typescriptFiles(join(root, directory))) {
        const text = await readFile(file, 'utf8');
        for (const match of text.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
          const name = match[1];
          if (!documented.has(name)) {
            missing.push(`${name} (${relative(root, file)})`);
          }
        }
      }
    }

    assert.deepEqual(
      [...new Set(missing)],
      [],
      `add these variables to .env.example: ${[...new Set(missing)].join(', ')}`,
    );
  });

  it('documents every variable docker-compose interpolates', async () => {
    const documented = await documentedVariables();
    const compose = await readFile(join(root, 'docker-compose.yml'), 'utf8');
    const interpolated = [...compose.matchAll(/\$\{([A-Z0-9_]+)/g)].map((match) => match[1]);
    const missing = [...new Set(interpolated)].filter((name) => !documented.has(name));

    assert.deepEqual(missing, [], `add these variables to .env.example: ${missing.join(', ')}`);
  });
});
