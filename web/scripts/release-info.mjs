const versionRE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function compareVersions(a, b) {
  if (!versionRE.test(a) || !versionRE.test(b) || a.length > 48 || b.length > 48) {
    throw Error('invalid release version');
  }
  const x = a.split('.').map(BigInt);
  const y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

export function bumpPatch(version) {
  compareVersions(version, version);
  const [major, minor, patch] = version.split('.');
  return `${major}.${minor}.${BigInt(patch) + 1n}`;
}

export function parseTagRefs(text) {
  const refs = new Map();
  const dereferenced = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-f]{40})\s+refs\/tags\/([^\s^]+)(\^\{\})?$/i);
    if (!match) continue;
    const [, sha, tag, isDeref] = match;
    const normalized = sha.toLowerCase();
    if (isDeref) {
      refs.set(tag, normalized);
      dereferenced.add(tag);
    } else if (!dereferenced.has(tag)) {
      refs.set(tag, normalized);
    }
  }
  return refs;
}

export function validateHistory(history, version) {
  if (!Array.isArray(history) || !history.length || history.length > 200 || history[0]?.version !== version) {
    throw Error('release history/version mismatch');
  }
  for (const [i, r] of history.entries()) {
    compareVersions(r.version, r.version);
    if (
      typeof r.title !== 'string' ||
      !r.title.trim() ||
      !Array.isArray(r.changes) ||
      !r.changes.length ||
      r.changes.some(c => typeof c !== 'string' || !c.trim()) ||
      (i && compareVersions(history[i - 1].version, r.version) <= 0)
    ) {
      throw Error('invalid release history');
    }
  }
  return history;
}

function semverReleases(releases) {
  const out = [];
  for (const r of releases) {
    const tagName = typeof r?.tag_name === 'string' ? r.tag_name : '';
    const v = tagName.startsWith('v') ? tagName.slice(1) : '';
    if (versionRE.test(v)) out.push({ ...r, tag_name: tagName, version: v });
  }
  return out;
}

export function planRelease(version, releases, options = {}) {
  compareVersions(version, version);
  if (!Array.isArray(releases)) throw Error('invalid remote release list');

  if (!options.autoBump) {
    const tag = 'v' + version;
    const matching = releases.find(r => r.tag_name === tag);
    if (matching?.draft) throw Error('release tag already has a draft; review required');
    if (matching) return { tag, publish: false };
    for (const r of releases) {
      const v = typeof r.tag_name === 'string' ? r.tag_name.slice(1) : '';
      if (r.tag_name?.startsWith('v') && versionRE.test(v) && !r.draft && compareVersions(v, version) > 0) {
        throw Error('release downgrade refused');
      }
    }
    return { tag, publish: true };
  }

  const valid = semverReleases(releases);
  const published = valid.filter(r => !r.draft).sort((a, b) => compareVersions(b.version, a.version));
  const highest = published[0] ?? null;
  const floor = highest && compareVersions(highest.version, version) > 0 ? highest.version : version;
  for (const r of valid) {
    if (r.draft && compareVersions(r.version, floor) >= 0) {
      throw Error('release tag already has a draft; review required');
    }
  }

  const commitSha = typeof options.commitSha === 'string' && options.commitSha ? options.commitSha.toLowerCase() : null;
  if (commitSha) {
    const tagRefs = options.tagRefs instanceof Map ? options.tagRefs : null;
    const sameCommit = published.find(r => {
      const resolved = tagRefs?.get(r.tag_name) ?? (typeof r.target_commitish === 'string' ? r.target_commitish.toLowerCase() : null);
      return resolved === commitSha;
    });
    if (sameCommit) {
      return {
        tag: sameCommit.tag_name,
        version: sameCommit.version,
        publish: false,
        autoBumped: false,
        previousTag: sameCommit.tag_name,
      };
    }
  }

  if (!highest || compareVersions(version, highest.version) > 0) {
    return {
      tag: 'v' + version,
      version,
      publish: true,
      autoBumped: false,
      previousTag: highest?.tag_name ?? null,
    };
  }

  const nextVersion = bumpPatch(highest.version);
  return {
    tag: 'v' + nextVersion,
    version: nextVersion,
    publish: true,
    autoBumped: true,
    previousTag: highest.tag_name,
  };
}

function parseReleaseEntry(release) {
  const lines = String(release.body ?? '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  let title = '';
  const changes = [];
  for (const line of lines) {
    if (!title && line.startsWith('# ')) {
      title = line.slice(2).trim();
    } else if (line.startsWith('- ')) {
      const item = line.slice(2).trim();
      if (item) changes.push(item);
    }
  }
  if (!title) {
    title = (typeof release.name === 'string' && release.name.trim()) || `发布 ${release.tag_name}`;
  }
  if (!changes.length) changes.push(title);
  return { version: release.version, title, changes };
}

export function mergeReleaseHistory(baseHistory, releases, targetVersion, autoEntry = null) {
  compareVersions(targetVersion, targetVersion);
  if (!Array.isArray(baseHistory) || !baseHistory.length) throw Error('invalid base release history');
  if (!Array.isArray(releases)) throw Error('invalid remote release list');

  const byVersion = new Map();
  for (const entry of baseHistory) {
    compareVersions(entry.version, entry.version);
    byVersion.set(entry.version, entry);
  }

  const floorVersion = baseHistory[0].version;
  for (const release of semverReleases(releases)) {
    if (release.draft) continue;
    if (
      compareVersions(release.version, floorVersion) > 0 &&
      compareVersions(release.version, targetVersion) < 0 &&
      !byVersion.has(release.version)
    ) {
      byVersion.set(release.version, parseReleaseEntry(release));
    }
  }

  if (autoEntry) {
    compareVersions(autoEntry.version, autoEntry.version);
    byVersion.set(autoEntry.version, autoEntry);
  }

  const merged = Array.from(byVersion.values())
    .sort((a, b) => compareVersions(b.version, a.version))
    .slice(0, 200);
  return validateHistory(merged, targetVersion);
}
