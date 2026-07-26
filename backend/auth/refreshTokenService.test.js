/**
 * auth/refreshTokenService.test.js
 * ----------------------------------------------------------------------------
 * Refresh Token 발급/회전/재사용 감지/폐기 테스트.
 * DB 대신 in-memory repository 를 주입하므로 외부 호출 0회.
 *
 * 실행: node auth/refreshTokenService.test.js  (npm run test:refresh-token)
 */

const assert = require('node:assert');
const crypto = require('crypto');

const svc = require('./refreshTokenService');
const { AUTH_ERROR_CODES } = require('./jwtService');

// --- in-memory repository (실제 SQL 계약과 동일한 시맨틱) ---
function createRepo() {
  const rows = new Map(); // id -> row
  return {
    rows,
    async insertSession({ id, userId, tokenHash, familyId, deviceLabel, expiresAt, now }) {
      for (const r of rows.values()) {
        if (r.token_hash === tokenHash) throw new Error('duplicate token_hash');
      }
      rows.set(id, {
        id,
        user_id: userId,
        token_hash: tokenHash,
        family_id: familyId,
        replaced_by_id: null,
        status: 'active',
        device_label: deviceLabel,
        expires_at: expiresAt,
        last_used_at: null,
        revoked_at: null,
        created_at: now,
        updated_at: now,
      });
      return { id };
    },
    async findByTokenHash(tokenHash) {
      for (const r of rows.values()) if (r.token_hash === tokenHash) return { ...r };
      return null;
    },
    async rotateSession({ currentSessionId, newSession, now }) {
      const cur = rows.get(currentSessionId);
      // 조건부 UPDATE: active 인 동안 한 번만 성공
      if (!cur || cur.status !== 'active') return false;
      cur.status = 'rotated';
      cur.last_used_at = now;
      cur.updated_at = now;
      await this.insertSession({ ...newSession, now });
      cur.replaced_by_id = newSession.id;
      return true;
    },
    async revokeSession(sessionId, now) {
      const r = rows.get(sessionId);
      if (!r || r.status === 'revoked') return 0;
      r.status = 'revoked';
      r.revoked_at = now;
      r.updated_at = now;
      return 1;
    },
    async revokeFamily(familyId, now) {
      let n = 0;
      for (const r of rows.values()) {
        if (r.family_id === familyId && r.status !== 'revoked') {
          r.status = 'revoked';
          r.revoked_at = now;
          n += 1;
        }
      }
      return n;
    },
    async revokeAllForUser(userId, now) {
      let n = 0;
      for (const r of rows.values()) {
        if (r.user_id === userId && r.status !== 'revoked') {
          r.status = 'revoked';
          r.revoked_at = now;
          n += 1;
        }
      }
      return n;
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

async function expectCode(fn, code) {
  try {
    await fn();
  } catch (error) {
    assert.strictEqual(error.code, code, `기대 ${code}, 실제 ${error.code}`);
    return error;
  }
  throw new assert.AssertionError({ message: `예상한 ${code} 오류가 발생하지 않았습니다.` });
}

async function main() {
  console.log('refreshTokenService 테스트\n');

  // --- 토큰 생성 규칙 ---
  await test('토큰은 충분히 긴 랜덤 값이고 매번 다르다', () => {
    const a = svc.generateRefreshToken();
    const b = svc.generateRefreshToken();
    assert.notStrictEqual(a, b);
    assert.ok(a.length >= 43, `길이 부족: ${a.length}`);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(a), 'base64url 이어야 한다');
  });

  await test('해시는 SHA-256 hex 64자이며 원문을 포함하지 않는다', () => {
    const token = svc.generateRefreshToken();
    const hash = svc.hashRefreshToken(token);
    assert.strictEqual(hash.length, 64);
    assert.ok(/^[0-9a-f]{64}$/.test(hash));
    assert.ok(!hash.includes(token));
    assert.strictEqual(hash, crypto.createHash('sha256').update(token).digest('hex'));
  });

  await test('TTL 파싱은 비정상 값에 기본값을 쓴다', () => {
    assert.strictEqual(svc.resolveTtlDays({ REFRESH_TOKEN_TTL_DAYS: '7' }), 7);
    [undefined, '', 'abc', '0', '-1', '999', '1.5'].forEach((v) => {
      assert.strictEqual(svc.resolveTtlDays({ REFRESH_TOKEN_TTL_DAYS: v }), svc.DEFAULT_TTL_DAYS);
    });
  });

  await test('기기 라벨은 제어문자를 제거하고 길이를 제한한다', () => {
    assert.strictEqual(svc.normalizeDeviceLabel('Android 15'), 'Android 15');
    assert.strictEqual(svc.normalizeDeviceLabel('  '), null);
    assert.strictEqual(svc.normalizeDeviceLabel(123), null);
    assert.strictEqual(svc.normalizeDeviceLabel('x'.repeat(100)).length, svc.MAX_DEVICE_LABEL_LENGTH);
  });

  // --- 발급 ---
  await test('발급 시 원문이 아니라 해시만 저장된다', async () => {
    const repo = createRepo();
    const issued = await svc.issueRefreshSession({ userId: 4, repository: repo });
    const stored = [...repo.rows.values()][0];

    assert.strictEqual(stored.token_hash, svc.hashRefreshToken(issued.token));
    // 어떤 컬럼에도 원문이 없어야 한다.
    assert.ok(!JSON.stringify(stored).includes(issued.token));
    assert.strictEqual(stored.status, 'active');
    assert.strictEqual(stored.family_id, stored.id, '최초 발급은 자기 자신이 family 시작점');
  });

  await test('양의 정수가 아닌 userId 는 발급하지 않는다', async () => {
    const repo = createRepo();
    for (const bad of [0, -1, 'abc', null, undefined, 1.5]) {
      await expectCode(
        () => svc.issueRefreshSession({ userId: bad, repository: repo }),
        AUTH_ERROR_CODES.CONFIGURATION
      );
    }
    assert.strictEqual(repo.rows.size, 0);
  });

  // --- 회전 ---
  await test('회전하면 새 토큰이 나오고 기존 토큰은 rotated 가 된다', async () => {
    const repo = createRepo();
    const first = await svc.issueRefreshSession({ userId: 4, repository: repo });
    const second = await svc.rotateRefreshSession({ token: first.token, repository: repo });

    assert.notStrictEqual(second.token, first.token);
    assert.strictEqual(second.userId, 4);
    assert.strictEqual(second.familyId, first.familyId, 'family 는 유지된다');

    const old = repo.rows.get(first.sessionId);
    assert.strictEqual(old.status, 'rotated');
    assert.strictEqual(old.replaced_by_id, second.sessionId);
    assert.strictEqual(repo.rows.get(second.sessionId).status, 'active');
  });

  await test('회전된 옛 토큰은 더 이상 쓸 수 없다', async () => {
    const repo = createRepo();
    const first = await svc.issueRefreshSession({ userId: 4, repository: repo });
    await svc.rotateRefreshSession({ token: first.token, repository: repo });

    await expectCode(
      () => svc.rotateRefreshSession({ token: first.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );
  });

  // --- 재사용 감지 ---
  await test('재사용이 감지되면 family 전체가 폐기된다', async () => {
    const repo = createRepo();
    const t1 = await svc.issueRefreshSession({ userId: 4, repository: repo });
    const t2 = await svc.rotateRefreshSession({ token: t1.token, repository: repo });
    const t3 = await svc.rotateRefreshSession({ token: t2.token, repository: repo });

    // 공격자가 탈취한 옛 토큰(t1)을 사용 → family 전체 차단
    await expectCode(
      () => svc.rotateRefreshSession({ token: t1.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );

    for (const r of repo.rows.values()) {
      assert.strictEqual(r.status, 'revoked', `${r.id} 가 폐기되지 않음`);
    }

    // 정상 사용자의 최신 토큰(t3)도 함께 무효화된다(설계상 의도).
    await expectCode(
      () => svc.rotateRefreshSession({ token: t3.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );
  });

  await test('다른 family 는 재사용 감지의 영향을 받지 않는다', async () => {
    const repo = createRepo();
    const phone = await svc.issueRefreshSession({ userId: 4, repository: repo });
    const tablet = await svc.issueRefreshSession({ userId: 4, repository: repo });

    await svc.rotateRefreshSession({ token: phone.token, repository: repo });
    await expectCode(
      () => svc.rotateRefreshSession({ token: phone.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );

    // 다른 기기 세션은 살아 있어야 한다.
    const still = await svc.rotateRefreshSession({ token: tablet.token, repository: repo });
    assert.ok(still.token);
  });

  // --- 만료 ---
  await test('만료된 토큰은 EXPIRED 이고 family 를 끊지 않는다', async () => {
    const repo = createRepo();
    const base = new Date('2026-01-01T00:00:00Z');
    const issued = await svc.issueRefreshSession({
      userId: 4,
      repository: repo,
      now: () => base,
      env: { REFRESH_TOKEN_TTL_DAYS: '1' },
    });

    const later = new Date(base.getTime() + 2 * 24 * 60 * 60 * 1000);
    await expectCode(
      () => svc.rotateRefreshSession({ token: issued.token, repository: repo, now: () => later }),
      AUTH_ERROR_CODES.EXPIRED
    );

    // 만료는 탈취 신호가 아니므로 해당 세션만 정리된다.
    assert.strictEqual(repo.rows.get(issued.sessionId).status, 'revoked');
  });

  // --- 위조/누락 ---
  await test('존재하지 않는 토큰은 INVALID', async () => {
    const repo = createRepo();
    await svc.issueRefreshSession({ userId: 4, repository: repo });
    await expectCode(
      () => svc.rotateRefreshSession({ token: svc.generateRefreshToken(), repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );
  });

  await test('토큰 누락은 MISSING', async () => {
    const repo = createRepo();
    for (const bad of ['', '   ', null, undefined, 123]) {
      await expectCode(
        () => svc.rotateRefreshSession({ token: bad, repository: repo }),
        AUTH_ERROR_CODES.MISSING
      );
    }
  });

  await test('다른 사용자의 토큰으로 내 사용자 ID 를 얻을 수 없다', async () => {
    const repo = createRepo();
    const other = await svc.issueRefreshSession({ userId: 9, repository: repo });
    const rotated = await svc.rotateRefreshSession({ token: other.token, repository: repo });
    // 사용자 ID 는 body 가 아니라 DB 세션에서만 온다.
    assert.strictEqual(rotated.userId, 9);
  });

  // --- 동시 회전 ---
  await test('동시 회전은 한쪽만 성공한다', async () => {
    const repo = createRepo();
    const issued = await svc.issueRefreshSession({ userId: 4, repository: repo });

    const results = await Promise.allSettled([
      svc.rotateRefreshSession({ token: issued.token, repository: repo }),
      svc.rotateRefreshSession({ token: issued.token, repository: repo }),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    assert.strictEqual(ok.length, 1, '정확히 하나만 성공해야 한다');
    assert.strictEqual(failed.length, 1);
    assert.strictEqual(failed[0].reason.code, AUTH_ERROR_CODES.INVALID);
  });

  // --- 폐기 ---
  await test('로그아웃하면 해당 세션만 폐기된다', async () => {
    const repo = createRepo();
    const a = await svc.issueRefreshSession({ userId: 4, repository: repo });
    const b = await svc.issueRefreshSession({ userId: 4, repository: repo });

    const result = await svc.revokeRefreshSession({ token: a.token, repository: repo });
    assert.strictEqual(result.revoked, true);
    assert.strictEqual(repo.rows.get(a.sessionId).status, 'revoked');
    assert.strictEqual(repo.rows.get(b.sessionId).status, 'active');
  });

  await test('존재하지 않는 토큰 로그아웃도 오류가 아니다(존재 은닉)', async () => {
    const repo = createRepo();
    assert.deepStrictEqual(
      await svc.revokeRefreshSession({ token: svc.generateRefreshToken(), repository: repo }),
      { revoked: false }
    );
    assert.deepStrictEqual(await svc.revokeRefreshSession({ token: '', repository: repo }), {
      revoked: false,
    });
  });

  await test('폐기된 토큰은 회전할 수 없다', async () => {
    const repo = createRepo();
    const issued = await svc.issueRefreshSession({ userId: 4, repository: repo });
    await svc.revokeRefreshSession({ token: issued.token, repository: repo });
    await expectCode(
      () => svc.rotateRefreshSession({ token: issued.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );
  });

  await test('logout-all 은 사용자의 모든 세션을 폐기한다', async () => {
    const repo = createRepo();
    await svc.issueRefreshSession({ userId: 4, repository: repo });
    await svc.issueRefreshSession({ userId: 4, repository: repo });
    const otherUser = await svc.issueRefreshSession({ userId: 9, repository: repo });

    const result = await svc.revokeAllUserSessions({ userId: 4, repository: repo });
    assert.strictEqual(result.revoked_count, 2);
    // 다른 사용자 세션은 영향받지 않는다.
    assert.strictEqual(repo.rows.get(otherUser.sessionId).status, 'active');
  });

  // --- 노출 방지 ---
  await test('오류 객체에 토큰 원문이 담기지 않는다', async () => {
    const repo = createRepo();
    const issued = await svc.issueRefreshSession({ userId: 4, repository: repo });
    await svc.revokeRefreshSession({ token: issued.token, repository: repo });

    const error = await expectCode(
      () => svc.rotateRefreshSession({ token: issued.token, repository: repo }),
      AUTH_ERROR_CODES.INVALID
    );
    const serialized = `${error.message} ${JSON.stringify({ code: error.code, message: error.message })}`;
    assert.ok(!serialized.includes(issued.token));
    assert.ok(!serialized.includes(svc.hashRefreshToken(issued.token)));
  });

  console.log(`\n🎉 ${passed}개 테스트 통과`);
}

main().catch((error) => {
  console.error('\n❌ 테스트 실패:');
  console.error(error);
  process.exit(1);
});
