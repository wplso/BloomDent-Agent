#!/usr/bin/env node
/**
 * scripts/lint-gate.js
 * ----------------------------------------------------------------------------
 * CI 용 lint 게이트.
 *
 * 저장소에는 이번 작업 이전부터 존재하던 lint error/warning 이 있다(baseline).
 * 전부 실패로 처리하면 CI 가 항상 빨간불이 되고, 반대로 전부 무시하면 새로 생긴
 * 문제를 놓친다. 그래서 **baseline 대비 증가분만** 실패로 본다.
 *
 *   - error 가 baseline 보다 늘면 → 실패
 *   - warning 이 baseline 보다 늘면 → 실패
 *   - 줄어들면 → 통과하고, baseline 갱신을 권한다
 *
 * baseline 은 scripts/lint-baseline.json 에 커밋돼 있다.
 *
 * 사용:
 *   node scripts/lint-gate.js            # 검사
 *   node scripts/lint-gate.js --update   # 현재 값으로 baseline 갱신
 *
 * `eslint --max-warnings` 는 **error 에는 영향을 주지 않기 때문에** 이 용도로 쓸 수 없다.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASELINE_PATH = path.join(__dirname, 'lint-baseline.json');

function runEslint() {
  // eslint 는 문제가 있으면 종료 코드가 0이 아니므로 stdout 을 직접 파싱한다.
  let stdout;
  try {
    stdout = execFileSync('npx', ['eslint', '.', '-f', 'json'], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === 'win32',
    });
  } catch (error) {
    stdout = error.stdout;
    if (!stdout) {
      console.error('eslint 실행에 실패했습니다.');
      console.error(error.stderr || error.message);
      process.exit(2);
    }
  }
  return JSON.parse(stdout);
}

function summarize(results) {
  let errorCount = 0;
  let warningCount = 0;
  const errorDetails = [];

  for (const file of results) {
    errorCount += file.errorCount;
    warningCount += file.warningCount;
    if (file.errorCount > 0) {
      const rel = path.relative(path.join(__dirname, '..'), file.filePath).replace(/\\/g, '/');
      const rules = file.messages
        .filter((m) => m.severity === 2)
        .map((m) => `${m.ruleId}@${m.line}`);
      errorDetails.push(`${rel} — ${rules.join(', ')}`);
    }
  }

  return { errorCount, warningCount, errorDetails };
}

function readBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  } catch (error) {
    return null;
  }
}

function main() {
  const update = process.argv.includes('--update');
  const current = summarize(runEslint());

  if (update) {
    fs.writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify({ errorCount: current.errorCount, warningCount: current.warningCount }, null, 2)}\n`
    );
    console.log(`baseline 갱신: error ${current.errorCount}, warning ${current.warningCount}`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error(`baseline 파일이 없습니다: ${BASELINE_PATH}`);
    console.error('`node scripts/lint-gate.js --update` 로 생성하세요.');
    process.exit(2);
  }

  console.log(`현재    : error ${current.errorCount}, warning ${current.warningCount}`);
  console.log(`baseline: error ${baseline.errorCount}, warning ${baseline.warningCount}`);

  if (current.errorDetails.length > 0) {
    console.log('\n기존부터 남아 있는 error (별도 정리 대상):');
    current.errorDetails.forEach((d) => console.log(`  - ${d}`));
  }

  const grewError = current.errorCount > baseline.errorCount;
  const grewWarning = current.warningCount > baseline.warningCount;

  if (grewError || grewWarning) {
    console.error('\n❌ lint 문제가 baseline 보다 늘었습니다.');
    if (grewError) {
      console.error(`   error ${baseline.errorCount} → ${current.errorCount}`);
    }
    if (grewWarning) {
      console.error(`   warning ${baseline.warningCount} → ${current.warningCount}`);
    }
    process.exit(1);
  }

  if (current.errorCount < baseline.errorCount || current.warningCount < baseline.warningCount) {
    console.log('\n✅ baseline 보다 줄었습니다. `node scripts/lint-gate.js --update` 로 갱신하세요.');
  } else {
    console.log('\n✅ baseline 대비 증가 없음.');
  }
}

main();
