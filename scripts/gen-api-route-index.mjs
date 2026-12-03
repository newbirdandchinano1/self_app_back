/**
 * S4：从 src/routes 生成 API 路由索引 + 表写路径表。
 *
 * 同源：
 * - 路由：扫 router.(get|post|put|patch|delete) + 自 routes/index.ts 起的 mount 前缀
 * - 写路径：src/config/tables.ts 的 GENERIC_WRITE_*（与 check:generic-write 同源）
 *
 * 用法：
 *   node scripts/gen-api-route-index.mjs          # 写入 docs/
 *   node scripts/gen-api-route-index.mjs --check  # 与已提交文件 diff，不一致则 exit 1
 *   node scripts/gen-api-route-index.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ROUTES_ROOT = path.join(ROOT, 'src/routes');
const TABLES_PATH = path.join(ROOT, 'src/config/tables.ts');
const OUT_MD = path.join(ROOT, 'docs/API_ROUTE_INDEX.md');
const OUT_JSON = path.join(ROOT, 'docs/api-route-index.json');

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check');
const DRY = args.has('--dry-run');

function relPosix(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/');
}

function joinUrl(...parts) {
  const raw = parts
    .filter((p) => p != null && p !== '')
    .map((p) => String(p))
    .join('/');
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`;
  return withSlash.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
}

/** @param {string} specifier @param {string} fromDir */
function resolveImport(specifier, fromDir) {
  if (!specifier.startsWith('.')) return null;
  const cleaned = specifier.replace(/\.js$/i, '');
  const base = path.resolve(fromDir, cleaned);
  // 优先文件 pages.ts，再目录 pages/index.ts（避免 app/pages.ts 与 pages/ 并存时误解析）
  const asFile = base.endsWith('.ts') ? base : `${base}.ts`;
  if (fs.existsSync(asFile) && fs.statSync(asFile).isFile()) return asFile;
  const asIndex = path.join(base, 'index.ts');
  if (fs.existsSync(asIndex) && fs.statSync(asIndex).isFile()) return asIndex;
  return null;
}

/** 解析 default import：import name from './x.js' */
function parseDefaultImports(src, fromDir) {
  /** @type {Map<string, string>} */
  const map = new Map();
  const re =
    /import\s+(\w+)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const abs = resolveImport(m[2], fromDir);
    if (abs) map.set(m[1], abs);
  }
  return map;
}

/**
 * 收集 router.use 挂载边。
 * 支持：
 *   router.use('/p', child)
 *   router.use(child)
 *   router.use('/p', requireAuth, child)
 *   router.use(requireAuth)  → 本文件鉴权闸门（非挂载）
 */
/** 去掉行注释与块注释，避免注释里的 router.use 伪匹配 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function parseUseMounts(src, imports) {
  /** @type {{ prefix: string, childVar: string|null, auth: boolean, isAuthGate: boolean }[]} */
  const mounts = [];
  const cleaned = stripComments(src);
  const re = /router\.use\s*\(([^;]*?)\)\s*;/gs;
  let m;
  while ((m = re.exec(cleaned))) {
    const argsSrc = m[1].trim();
    if (/^requireAuth\b/.test(argsSrc) && !argsSrc.includes(',')) {
      mounts.push({ prefix: '', childVar: null, auth: true, isAuthGate: true });
      continue;
    }
    if (
      /^createAppConcurrencyMiddleware|^createConcurrencyMiddleware|^apiConcurrency/.test(
        argsSrc,
      )
    ) {
      continue;
    }

    const strMatch = argsSrc.match(/^['"`]([^'"`]+)['"`]\s*,/);
    const prefix = strMatch ? strMatch[1] : '';
    const rest = strMatch ? argsSrc.slice(strMatch[0].length).trim() : argsSrc;
    const parts = rest.split(',').map((s) => s.trim()).filter(Boolean);
    const auth = parts.some((p) => p === 'requireAuth');
    const childVar =
      parts.find((p) => imports.has(p)) ||
      (!strMatch && imports.has(parts[0]) ? parts[0] : null);
    if (!childVar && !strMatch) {
      if (parts.includes('requireAuth')) {
        mounts.push({ prefix: '', childVar: null, auth: true, isAuthGate: true });
      }
      continue;
    }
    if (!childVar) continue;
    mounts.push({ prefix, childVar, auth, isAuthGate: false });
  }
  return mounts;
}

/** 解析文件内 `const NAME = [ 'a', 'b' ] as const` 字符串数组 */
function extractStringArrayConst(src, name) {
  const re = new RegExp(
    `(?:const|let)\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*(?:as const)?`,
  );
  const m = src.match(re);
  if (!m) return null;
  const out = [...m[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
  return out.length ? out : null;
}

/**
 * 展开 `` `${prefix}/adjust` ``：若位于 `for (const prefix of ARR)` 内，用 ARR 字面量展开。
 */
function expandTemplatePath(src, templateInner, callIndex) {
  // 仅支持 ${ident}... 形式
  const m = templateInner.match(/^\$\{(\w+)\}([\s\S]*)$/);
  if (!m) return [`/${templateInner}`]; // 回退：原样（带 ${}）供人工发现
  const ident = m[1];
  const suffix = m[2];
  // 向前找最近的 for (const ident of NAME)
  const before = src.slice(0, callIndex);
  const forRe = new RegExp(
    `for\\s*\\(\\s*const\\s+${ident}\\s+of\\s+(\\w+)\\s*\\)`,
    'g',
  );
  let last = null;
  let fm;
  while ((fm = forRe.exec(before))) last = fm[1];
  if (!last) return [`\${${ident}}${suffix}`];
  const values = extractStringArrayConst(src, last);
  if (!values) return [`\${${ident}}${suffix}`];
  return values.map((p) => `${p}${suffix}`);
}

/**
 * 扫单个路由文件的 method 注册（尽力推断 auth）。
 * authInherited：父 mount 已 requireAuth
 */
function scanRouteHandlers(fileAbs, mountPrefix, authInherited) {
  const src = fs.readFileSync(fileAbs, 'utf8');
  const lines = src.split(/\r?\n/);
  let fileAuthGateLine = Infinity;
  for (let i = 0; i < lines.length; i++) {
    if (/router\.use\s*\(\s*requireAuth\s*\)/.test(lines[i])) {
      fileAuthGateLine = i;
      break;
    }
  }

  /** @type {{ method: string, path: string, line: number, auth: string, file: string }[]} */
  const routes = [];
  // 普通字符串路径 + 模板字符串路径
  const methodRe =
    /router\.(get|post|put|patch|delete)\s*\(\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*)*(?:['"]([^'"]+)['"]|`([^`]+)`)/g;

  let m;
  while ((m = methodRe.exec(src))) {
    const method = m[1].toUpperCase();
    const literalPath = m[2];
    const templateInner = m[3];
    const idx = m.index;
    const line = src.slice(0, idx).split(/\r?\n/).length;
    const lineIdx = line - 1;

    const snippet = src.slice(idx, Math.min(src.length, idx + 280));
    const inlineAuth = /\brequireAuth\b/.test(snippet.split('=>')[0] || snippet);
    const afterGate = lineIdx > fileAuthGateLine;
    let auth = 'unknown';
    if (authInherited || inlineAuth || afterGate) auth = 'yes';
    else if (fileAuthGateLine === Infinity && !inlineAuth) auth = 'no';
    else if (!afterGate && !inlineAuth) auth = 'no';

    const pathVariants = literalPath
      ? [literalPath]
      : expandTemplatePath(src, templateInner, idx);

    for (const routePath of pathVariants) {
      routes.push({
        method,
        path: joinUrl(mountPrefix, routePath),
        line,
        auth,
        file: relPosix(fileAbs),
      });
    }
  }
  return routes;
}

/**
 * 自 entry 起 DFS 展开挂载树。
 */
function walkMountTree(fileAbs, prefix, authInherited, seen, outRoutes) {
  const key = `${fileAbs}::${prefix}::${authInherited}`;
  if (seen.has(key)) return;
  seen.add(key);

  const src = fs.readFileSync(fileAbs, 'utf8');
  const dir = path.dirname(fileAbs);
  const imports = parseDefaultImports(src, dir);
  const mounts = parseUseMounts(src, imports);

  // 本文件自身的 handler（index 类文件也可能直接挂 get）
  outRoutes.push(...scanRouteHandlers(fileAbs, prefix, authInherited));

  let authAfterGate = authInherited;
  for (const mount of mounts) {
    if (mount.isAuthGate) {
      authAfterGate = true;
      continue;
    }
    const childAbs = imports.get(mount.childVar);
    if (!childAbs) continue;
    walkMountTree(
      childAbs,
      joinUrl(prefix, mount.prefix),
      authAfterGate || mount.auth,
      seen,
      outRoutes,
    );
  }
}

function extractObjectEntries(src, constName) {
  const re = new RegExp(
    `export const ${constName}\\s*=\\s*\\{([\\s\\S]*?)\\n\\}\\s*as const`,
  );
  const m = src.match(re);
  if (!m) return null;
  const body = m[1];
  /** @type {{ key: string, value: string|null }[]} */
  const entries = [];
  // 支持 key: '...' 同行或下一行
  const entryRe =
    /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)"|([A-Za-z0-9_]+))?/g;
  let em;
  while ((em = entryRe.exec(body))) {
    const key = em[1];
    // 跳过注释里的伪匹配：行首或逗号后才算
    const before = body.slice(Math.max(0, em.index - 80), em.index);
    if (/\/\/[^\n]*$/.test(before.split(/\r?\n/).pop() || '')) continue;
    const value =
      em[2] != null ? em[2].replace(/\\'/g, "'") : em[3] != null ? em[3] : em[4] != null ? em[4] : null;
    entries.push({ key, value });
  }
  return entries;
}

function extractAllowedTablesArray(src) {
  const m = src.match(
    /export const ALLOWED_TABLES\s*=\s*\[([\s\S]*?)\]\s*as const/,
  );
  if (!m) return null;
  const keys = [];
  for (const line of m[1].split(/\r?\n/)) {
    const km = line.match(/^\s*'([A-Za-z_][A-Za-z0-9_]*)'\s*,?\s*$/);
    if (km) keys.push(km[1]);
  }
  return keys;
}

function buildWritePaths() {
  const src = fs.readFileSync(TABLES_PATH, 'utf8');
  const allowed = extractAllowedTablesArray(src);
  const forbidden = extractObjectEntries(src, 'GENERIC_WRITE_FORBIDDEN_TABLES');
  const writeAllowed = extractObjectEntries(src, 'GENERIC_WRITE_ALLOWED_TABLES');
  if (!allowed || !forbidden || !writeAllowed) {
    throw new Error('无法解析 tables.ts 中的 ALLOWED / FORBIDDEN / WRITE_ALLOWED');
  }
  const forbiddenMap = new Map(forbidden.map((e) => [e.key, e.value || '']));
  const allowedMap = new Map(writeAllowed.map((e) => [e.key, e.value || '']));

  return allowed.map((table) => {
    if (forbiddenMap.has(table)) {
      return {
        table,
        genericWrite: false,
        class: null,
        dedicatedOrNote: forbiddenMap.get(table) || '（专用 API，见域 REST）',
      };
    }
    if (allowedMap.has(table)) {
      const cls = allowedMap.get(table);
      return {
        table,
        genericWrite: true,
        class: cls,
        dedicatedOrNote: `允许 POST/PUT/PATCH/DELETE /api/app/data/${table}（类 ${cls}）`,
      };
    }
    return {
      table,
      genericWrite: null,
      class: null,
      dedicatedOrNote: '⚠ 未分类（check:generic-write 应失败）',
    };
  });
}

function dedupeRoutes(routes) {
  const seen = new Set();
  const out = [];
  for (const r of routes) {
    const k = `${r.method} ${r.path} ${r.file}:${r.line}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  out.sort((a, b) => {
    const p = a.path.localeCompare(b.path);
    if (p !== 0) return p;
    return a.method.localeCompare(b.method);
  });
  return out;
}

function renderMarkdown(routes, writePaths) {
  const generatedAt = new Date().toISOString().slice(0, 10);
  const lines = [];
  lines.push('# API 路由索引 + 表写路径（生成物）');
  lines.push('');
  lines.push('> **勿手改。** 由 `npm run gen:api-index`（`scripts/gen-api-route-index.mjs`）生成。');
  lines.push(
    `> 生成日：${generatedAt}。鉴权列为尽力推断（router.use(requireAuth) / 内联 / 父 mount）。`,
  );
  lines.push(
    '> 契约权威：[`../API_CONTRACT.md`](../API_CONTRACT.md)；写策略门禁：`npm run check:generic-write`。',
  );
  lines.push('');
  lines.push('## 1. 路由索引');
  lines.push('');
  lines.push(`共 **${routes.length}** 条（含静态页 / admin / news import）。`);
  lines.push('');
  lines.push('| METHOD | 路径 | 鉴权 | 源文件:行 |');
  lines.push('|--------|------|------|-----------|');
  for (const r of routes) {
    lines.push(`| ${r.method} | \`${r.path}\` | ${r.auth} | \`${r.file}:${r.line}\` |`);
  }
  lines.push('');
  lines.push('### 常用速查');
  lines.push('');
  const must = [
    '/api/app/pages/tasks',
    '/api/app/sync/changes',
    '/api/app/sync/stream',
    '/api/app/data/:table',
    '/api/app/auth/login',
  ];
  for (const needle of must) {
    const hits = routes.filter(
      (r) => r.path === needle || r.path.startsWith(`${needle}/`) || r.path.includes(needle.replace(':table', '')),
    );
    const ok = hits.length > 0 ? '✓' : '✗ 缺失';
    lines.push(`- ${ok} \`${needle}\`（命中 ${hits.length}）`);
  }
  lines.push('');
  lines.push('## 2. 表 → 写路径');
  lines.push('');
  lines.push('与 `src/config/tables.ts` 的 `GENERIC_WRITE_FORBIDDEN_TABLES` / `GENERIC_WRITE_ALLOWED_TABLES` **同源**；');
  lines.push('禁止维护第二份真相。`通用写` = 是否允许经 `/api/app/data/:table` 做 POST/PUT/PATCH/DELETE（GET 列表/单行仍可能允许）。');
  lines.push('');
  lines.push('| 表名 | 通用写 | 类 | 推荐域路径 / 备注 |');
  lines.push('|------|--------|----|-------------------|');
  for (const w of writePaths) {
    const gw =
      w.genericWrite === true ? '是' : w.genericWrite === false ? '**否**' : '?';
    const cls = w.class ?? '—';
    const note = (w.dedicatedOrNote || '').replace(/\|/g, '\\|');
    lines.push(`| \`${w.table}\` | ${gw} | ${cls} | ${note} |`);
  }
  lines.push('');
  lines.push('### 新人问答示例');
  lines.push('');
  lines.push('- **`wardrobe_items` 能否 `POST /api/app/data/wardrobe_items`？** → **否**；走 `POST/PUT/PATCH/DELETE /api/app/wardrobe/items`。');
  lines.push('- **`tasks` 能否通用写？** → **是**（类 B，过渡：级联/校验仍经 domains public）。');
  lines.push('- **`points_wallet`？** → **否**；走 `POST /api/app/points/adjust` 等。');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function main() {
  const entry = path.join(ROUTES_ROOT, 'index.ts');
  if (!fs.existsSync(entry)) {
    console.error('✗ 找不到', relPosix(entry));
    process.exit(1);
  }

  /** @type {any[]} */
  const rawRoutes = [];
  walkMountTree(entry, '', false, new Set(), rawRoutes);
  const routes = dedupeRoutes(rawRoutes);
  const writePaths = buildWritePaths();

  const md = renderMarkdown(routes, writePaths);
  const json = `${JSON.stringify(
    {
      generatedBy: 'scripts/gen-api-route-index.mjs',
      routeCount: routes.length,
      routes,
      writePaths,
    },
    null,
    2,
  )}\n`;

  const mustPaths = [
    '/api/app/pages/tasks',
    '/api/app/sync/changes',
    '/api/app/data/:table',
  ];
  const missingMust = mustPaths.filter((p) => !routes.some((r) => r.path === p));
  if (missingMust.length) {
    console.error('✗ 生成结果缺少关键路径：', missingMust.join(', '));
    process.exit(1);
  }

  if (CHECK) {
    let failed = false;
    for (const [abs, next] of [
      [OUT_MD, md],
      [OUT_JSON, json],
    ]) {
      if (!fs.existsSync(abs)) {
        console.error(`✗ 缺少已提交文件：${relPosix(abs)}（请先 npm run gen:api-index）`);
        failed = true;
        continue;
      }
      const prev = fs.readFileSync(abs, 'utf8');
      if (prev !== next) {
        console.error(`✗ ${relPosix(abs)} 与生成结果不一致（请重新 gen:api-index 并提交）`);
        failed = true;
      }
    }
    if (failed) process.exit(1);
    console.log(
      `✓ api-index check：routes=${routes.length} writePaths=${writePaths.length}`,
    );
    process.exit(0);
  }

  if (DRY) {
    console.log(md);
    console.log(
      `\n# dry-run: routes=${routes.length} writePaths=${writePaths.length}`,
    );
    process.exit(0);
  }

  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.writeFileSync(OUT_MD, md, 'utf8');
  fs.writeFileSync(OUT_JSON, json, 'utf8');
  console.log(
    `✓ wrote ${relPosix(OUT_MD)} + ${relPosix(OUT_JSON)} (routes=${routes.length}, tables=${writePaths.length})`,
  );
}

main();
