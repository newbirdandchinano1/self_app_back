/**
 * 阶段 3.2 步骤 5：routes/scripts 等直连新路径，删除 src/services/** 兼容壳。
 *
 *   node scripts/_drop-services-compat.mjs
 *   node scripts/_drop-services-compat.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const SERVICES = path.join(SRC, 'services');
const DRY = process.argv.includes('--dry-run');

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkTs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'dist') continue;
      walkTs(full, out);
    } else if (/\.(ts|mjs|js)$/.test(ent.name) && !ent.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** servicesRel (posix, under services/, .ts) → newAbs */
function buildStubTargetMap() {
  const map = new Map();
  for (const abs of walkTs(SERVICES)) {
    if (!abs.endsWith('.ts')) continue;
    const text = fs.readFileSync(abs, 'utf8');
    const m = text.match(/\bfrom\s+['"]([^'"]+)['"]/);
    if (!m) {
      console.warn('no from in stub:', toPosix(path.relative(ROOT, abs)));
      continue;
    }
    const targetAbs = path.resolve(path.dirname(abs), m[1].replace(/\.js$/, '.ts'));
    // index.ts resolution
    let resolved = targetAbs;
    if (!fs.existsSync(resolved) && fs.existsSync(path.join(targetAbs.replace(/\.ts$/, ''), 'index.ts'))) {
      resolved = path.join(targetAbs.replace(/\.ts$/, ''), 'index.ts');
    }
    if (!fs.existsSync(resolved) && fs.existsSync(targetAbs.replace(/\.ts$/, '/index.ts'))) {
      resolved = targetAbs.replace(/\.ts$/, '/index.ts');
    }
    const servicesRel = toPosix(path.relative(SERVICES, abs));
    map.set(servicesRel, resolved);
  }
  return map;
}

function resolveServicesImport(fromAbs, spec) {
  // Only rewrite specs that point into services/
  if (!spec.includes('services/') && !spec.includes('services\\')) return null;
  // Resolve relative or from scripts/src
  let base;
  if (spec.startsWith('.')) {
    base = path.resolve(path.dirname(fromAbs), spec.replace(/\.js$/, '').replace(/\.ts$/, ''));
  } else {
    return null;
  }
  // Normalize to .ts path under services
  const candidates = [`${base}.ts`, path.join(base, 'index.ts'), base.endsWith('.ts') ? base : null].filter(
    Boolean,
  );
  for (const c of candidates) {
    const norm = path.normalize(c);
    if (norm.startsWith(SERVICES + path.sep) || norm === SERVICES) {
      return toPosix(path.relative(SERVICES, norm.endsWith('.ts') ? norm : `${norm}.ts`));
    }
    // If file was already deleted in dry sense — still check path string
    const relTry = toPosix(path.relative(SERVICES, norm.endsWith('.ts') ? norm : `${norm}.ts`));
    if (!relTry.startsWith('..')) return relTry;
  }
  // Path may literally contain /services/ in the middle after resolve
  const withTs = `${base}.ts`;
  const rel = toPosix(path.relative(SERVICES, withTs));
  if (!rel.startsWith('..')) return rel;
  return null;
}

function relativeImport(fromAbs, toAbs) {
  let rel = toPosix(path.relative(path.dirname(fromAbs), toAbs));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel.replace(/\.ts$/, '.js');
}

const FROM_RE = /\bfrom\s+['"]([^'"]+)['"]/g;
const IMPORT_CALL_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function main() {
  const stubMap = buildStubTargetMap();
  console.log(`stub map size=${stubMap.size} dry=${DRY}`);

  const rewriteRoots = [path.join(ROOT, 'src'), path.join(ROOT, 'scripts')];
  let filesChanged = 0;
  let specsFixed = 0;
  const unresolved = [];

  for (const root of rewriteRoots) {
    for (const abs of walkTs(root)) {
      // skip services themselves — will delete
      if (abs.startsWith(SERVICES + path.sep)) continue;
      let text = fs.readFileSync(abs, 'utf8');
      if (!text.includes('services/')) continue;
      let changed = false;

      function rewriteSpec(spec) {
        if (!spec.includes('services/')) return spec;
        const servicesRel = resolveServicesImport(abs, spec);
        if (!servicesRel) {
          // try normalizing: .../services/foo → foo.ts
          const idx = spec.replace(/\\/g, '/').indexOf('services/');
          if (idx >= 0) {
            let rest = spec.replace(/\\/g, '/').slice(idx + 'services/'.length);
            rest = rest.replace(/\.js$/, '.ts').replace(/\.ts$/, '') + '.ts';
            // handle trailing without file
            if (stubMap.has(rest)) {
              const next = relativeImport(abs, stubMap.get(rest));
              if (next !== spec) {
                specsFixed += 1;
                changed = true;
                return next;
              }
            }
            // index
            const asIndex = rest.replace(/\.ts$/, '/index.ts');
            if (stubMap.has(asIndex)) {
              const next = relativeImport(abs, stubMap.get(asIndex));
              specsFixed += 1;
              changed = true;
              return next;
            }
          }
          unresolved.push(`${toPosix(path.relative(ROOT, abs))} :: ${spec}`);
          return spec;
        }
        let target = stubMap.get(servicesRel);
        if (!target && stubMap.has(servicesRel.replace(/\.ts$/, '/index.ts'))) {
          target = stubMap.get(servicesRel.replace(/\.ts$/, '/index.ts'));
        }
        // services/foo.ts might map; also try index for directory-style
        if (!target) {
          unresolved.push(`${toPosix(path.relative(ROOT, abs))} :: ${spec} (rel=${servicesRel})`);
          return spec;
        }
        const next = relativeImport(abs, target);
        if (next !== spec) {
          specsFixed += 1;
          changed = true;
          return next;
        }
        return spec;
      }

      text = text.replace(FROM_RE, (m, spec) => {
        const n = rewriteSpec(spec);
        return m.replace(spec, n);
      });
      text = text.replace(IMPORT_CALL_RE, (m, spec) => {
        const n = rewriteSpec(spec);
        return m.replace(spec, n);
      });

      if (changed) {
        filesChanged += 1;
        if (!DRY) fs.writeFileSync(abs, text, 'utf8');
        else console.log('UPDATE', toPosix(path.relative(ROOT, abs)));
      }
    }
  }

  console.log(`rewrote files=${filesChanged} specs=${specsFixed}`);
  if (unresolved.length) {
    console.log('-- unresolved --');
    for (const u of [...new Set(unresolved)].slice(0, 40)) console.log(' ', u);
    if (unresolved.length > 40) console.log(`  ... +${unresolved.length - 40}`);
  }

  if (DRY) {
    console.log('dry-run: skip delete services/');
    return;
  }

  // delete services tree
  fs.rmSync(SERVICES, { recursive: true, force: true });
  console.log('deleted src/services/');
}

main();
