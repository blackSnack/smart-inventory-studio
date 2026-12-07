import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mergeReleaseHistory, parseTagRefs, planRelease, validateHistory } from './release-info.mjs';

function collectChangesSince(previousTag) {
  const args = ['log', '--first-parent', '--format=%s'];
  if (previousTag) {
    try {
      execFileSync('git', ['rev-parse', '--verify', previousTag], { stdio: 'ignore' });
      args.push(`${previousTag}..HEAD`);
    } catch {
      args.push('-n', '20');
    }
  } else {
    args.push('-n', '20');
  }

  let output = '';
  try {
    output = execFileSync('git', args, { encoding: 'utf8' });
  } catch {
    try {
      output = execFileSync('git', ['log', '-1', '--format=%s'], { encoding: 'utf8' });
    } catch {
      output = '';
    }
  }

  const lines = output
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 20);
  return lines.length ? lines : ['主分支更新自动发布'];
}

const pkg = JSON.parse(await readFile('web/package.json', 'utf8'));
const lock = JSON.parse(await readFile('web/package-lock.json', 'utf8'));
const history = validateHistory(JSON.parse(await readFile('web/release-history.json', 'utf8')), pkg.version);

const groups = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!Array.isArray(groups) || !groups.every(Array.isArray)) {
  throw Error('invalid paginated release list');
}

const tagsPath = process.argv[3];
const outDir = process.argv[4] || 'release-plan-out';
const tagRefs = tagsPath ? parseTagRefs(await readFile(tagsPath, 'utf8')) : new Map();

const plan = planRelease(pkg.version, groups.flat(), {
  autoBump: true,
  commitSha: process.env.GITHUB_SHA || null,
  tagRefs,
});

if (plan.publish) {
  const autoEntry = plan.autoBumped
    ? {
        version: plan.version,
        title: `自动发布 ${plan.tag}`,
        changes: collectChangesSince(plan.previousTag),
      }
    : null;

  const effectiveHistory = mergeReleaseHistory(history, groups.flat(), plan.version, autoEntry);
  const effectivePkg = { ...pkg, version: plan.version };
  const effectiveLock = {
    ...lock,
    version: plan.version,
    packages: {
      ...lock.packages,
      '': {
        ...(lock.packages?.[''] ?? {}),
        version: plan.version,
      },
    },
  };

  const notes =
    `# ${effectiveHistory[0].title}\n\n` +
    `${effectiveHistory[0].changes.map(s => `- ${s}`).join('\n')}\n\n` +
    'Preview release; live inventory writes and physical-device acceptance are not complete.\n';

  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'package.json'), JSON.stringify(effectivePkg, null, 2) + '\n');
  await writeFile(join(outDir, 'package-lock.json'), JSON.stringify(effectiveLock, null, 2) + '\n');
  await writeFile(join(outDir, 'release-history.json'), JSON.stringify(effectiveHistory, null, 2) + '\n');
  await writeFile(join(outDir, 'RELEASE-NOTES.md'), notes);
  await writeFile('release-notes.md', notes);
}

if (process.env.GITHUB_OUTPUT) {
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `tag=${plan.tag}\nversion=${plan.version}\npublish=${plan.publish}\nauto_bumped=${Boolean(plan.autoBumped)}\n`,
  );
}
