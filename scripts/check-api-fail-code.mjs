/**
 * fail() 业务码门禁（S6.b）：routes / middlewares 中 fail( 的 code 参数
 * 须为 ApiErrorCode.*、err.code，或字面量白名单（含过渡 -1）。
 *
 * 初期默认 warn（exit 0）；`--strict` 或环境 API_FAIL_CODE_STRICT=1 时违例 exit 1。
 * 切换日见 API_CONTRACT.md §2.2（默认 2026-12-10 起建议 CI 开 strict）。
 *
 * 用法：
 *   npm run check:api-fail-code
 *   npm run check:api-fail-code -- --strict
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = [
  path.join(ROOT, 'src', 'routes'),
  path.join(ROOT, 'src', 'middlewares'),
];
const CODES_PATH = path.join(ROOT, 'src', 'utils', 'api-error-codes.ts');

const STRICT =
  process.argv.includes('--strict') || process.env.API_FAIL_CODE_STRICT === '1';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkTsFiles(dir, out) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of ents) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walkTsFiles(full, out);
      continue;
    }
    if (!/\.ts$/.test(ent.name) || ent.name.endsWith('.d.ts')) continue;
    out.push(full);
  }
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 从 api-error-codes.ts 抽出数值字面量白名单 */
function loadAllowedNumericLiterals() {
  const src = fs.readFileSync(CODES_PATH, 'utf8');
  const nums = new Set([-1, 0]);
  for (const m of src.matchAll(/:\s*(-?\d+)\s*,/g)) {
    nums.add(Number(m[1]));
  }
  return nums;
}

/**
 * 在从 `fail(` 起的文本中取第 3 个实参（粗解析，够用门禁）。
 * @param {string} textFromFail
 * @returns {string | null} null = 未传第 3 参（默认 UNCLASSIFIED）
 */
function extractFailCodeArg(textFromFail) {
  let i = 4; // after 'fail'
  while (i < textFromFail.length && /\s/.test(textFromFail[i])) i += 1;
  if (textFromFail[i] !== '(') return null;
  i += 1;

  const args = [];
  let depth = 1;
  let start = i;
  let inStr = null;
  for (; i < textFromFail.length && depth > 0; i += 1) {
    const ch = textFromFail[i];
    if (inStr) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        const piece = textFromFail.slice(start, i).trim();
        if (piece) args.push(piece);
        break;
      }
      continue;
    }
    if (ch === ',' && depth === 1) {
      args.push(textFromFail.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (args.length < 3) return null; // 默认 ApiErrorCode.UNCLASSIFIED
  return args[2];
}

/**
 * @param {string} codeArg
 * @param {Set<number>} allowedNums
 */
function isAllowedCodeArg(codeArg, allowedNums) {
  const a = codeArg.trim();
  if (!a) return true;
  if (/^ApiErrorCode\.\w+$/.test(a)) return true;
  if (/^err\.code$/.test(a)) return true;
  if (/^e\.code$/.test(a)) return true;
  // 一元负号数字 / 纯数字
  if (/^-?\d+$/.test(a)) {
    return allowedNums.has(Number(a));
  }
  return false;
}

function main() {
  const allowedNums = loadAllowedNumericLiterals();
  const files = [];
  for (const d of SCAN_DIRS) walkTsFiles(d, files);

  /** @type {{ rel: string, line: number, arg: string }[]} */
  const bad = [];
  let failCallCount = 0;

  for (const full of files) {
    const rel = toPosix(path.relative(ROOT, full));
    const raw = fs.readFileSync(full, 'utf8');
    const body = stripComments(raw);
    const lines = body.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (!/\bfail\s*\(/.test(line)) continue;

      // 从本行起拼一段，覆盖多行 fail(
      const from = lines.slice(i, i + 12).join('\n');
      const idx = from.search(/\bfail\s*\(/);
      if (idx < 0) continue;
      failCallCount += 1;
      const codeArg = extractFailCodeArg(from.slice(idx));
      if (codeArg == null) continue; // 默认 -1 / UNCLASSIFIED
      if (!isAllowedCodeArg(codeArg, allowedNums)) {
        bad.push({ rel, line: i + 1, arg: codeArg });
      }
    }
  }

  if (bad.length === 0) {
    console.log(
      `✓ check:api-fail-code — ${failCallCount} fail() 调用，code 均在枚举/白名单` +
        (STRICT ? ' (strict)' : ' (warn mode)'),
    );
    return;
  }

  const header = STRICT
    ? '✗ check:api-fail-code（strict）未登记的 fail code：'
    : '⚠ check:api-fail-code（warn）未登记的 fail code（不阻断；--strict 后失败）：';

  console[STRICT ? 'error' : 'warn'](header);
  for (const b of bad) {
    console[STRICT ? 'error' : 'warn'](`  - ${b.rel}:${b.line}  code=${b.arg}`);
  }
  console[STRICT ? 'error' : 'warn'](
    '\n允许：ApiErrorCode.* / err.code / api-error-codes.ts 中的数字字面量（含 -1）。见 API_CONTRACT §2.2',
  );

  if (STRICT) process.exit(1);
}

main();
