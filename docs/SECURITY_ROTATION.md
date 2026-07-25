# Secret 회전 절차

이 문서는 **실제 Secret 값을 담지 않는다.** 값은 로컬 `backend/.env` 에만 존재한다.

## 1. 유출된 Secret

| 항목 | 내용 |
| --- | --- |
| 종류 | 로컬 개발용 MariaDB **root 비밀번호** |
| 위치 | `backend/docker-compose.yml` (`MARIADB_ROOT_PASSWORD` 의 fallback 기본값) |
| 형태 | `${DB_PASSWORD:-<평문값>}` — 변수 미설정 시 쓰이는 하드코딩 기본값 |
| 커밋 | `41e869b` (저장소 최초 커밋)에 이미 포함 |
| 현재 상태 | **제거 완료.** `${DB_PASSWORD:?...}` 로 교체해 값이 없으면 컨테이너가 기동하지 않는다 |

부수 사실: 로컬 `backend/.env` 의 `DB_PASSWORD` 가 이 fallback 기본값과 **동일한 값**이었다.
즉 개발자가 compose 기본값을 그대로 쓰고 있었다.

### 노출 범위 판정

| 질문 | 판정 | 근거 |
| --- | --- | --- |
| 개발 전용인가? | **예 (개발 전용으로 판정)** | compose 파일에 박힌 로컬 컨테이너 기본값이고, `backend/.env` 의 `DB_HOST` 가 `127.0.0.1` 이라 로컬 컨테이너만 가리킨다 |
| 운영 DB에서 쓰이는가? | **아니오 (저장소 근거상)** | 운영 배포는 `.github/workflows/deploy.yml` 이 `${{ secrets.DB_PASSWORD }}` 로 주입한다. 저장소의 어떤 파일도 운영 DB 비밀번호를 담지 않는다 |
| 공유 DB에서 쓰이는가? | **판정 불가** | GitHub Actions Secret 의 실제 값은 저장소에서 확인할 수 없다. 운영 Secret 이 우연히 같은 값으로 설정돼 있을 가능성은 배제할 수 없다 |

> ⚠️ **확인이 필요한 유일한 항목**: GitHub 저장소 Settings → Secrets 의 `DB_PASSWORD`
> 가 이 유출된 값과 같은지. 같다면 **운영 DB 비밀번호도 즉시 회전 대상**이다.
> 이는 저장소 파일만으로는 판정할 수 없으므로 사람이 직접 확인해야 한다.

## 2. 회전 대상

| 우선순위 | 대상 | 사유 |
| --- | --- | --- |
| P0 | GitHub Actions `secrets.DB_PASSWORD` | 위 확인 결과 동일하면 즉시 회전 |
| P1 | 로컬 Docker MariaDB root 비밀번호 | 값이 공개 히스토리에 있음. 로컬 전용이라 실효 위험은 낮지만 재사용 방지를 위해 회전 권장 |
| P2 | 로컬 `backend/.env` 의 `DB_PASSWORD` | 위와 원자적으로 함께 변경해야 함 |
| — | `JWT_SECRET` | **회전 불필요.** 이번 작업에서 새로 생성했고 커밋된 적 없음 |
| — | Gemini / Cloudinary / Shopify | **유출 근거 없음.** 스캔 결과 추적 파일에 실제 값 0건 |

## 3. 회전 절차 — 로컬 Docker DB

**실행 전 승인 필요.** DB 접근이 끊기는 작업이므로 별도 승인 없이 실행하지 않는다.

### 방식 A — 컨테이너 재생성 (데이터 폐기 가능할 때, 권장)

로컬 DB 는 `npm run setup-db` + `migrate:agent` + seed 로 언제든 재구성할 수 있다.
단, **현재 E2E 시연용 fixture(user_id=4)가 사라지므로** 보존이 필요하면 방식 B 를 쓴다.

```bash
cd backend

# 1) 새 강한 비밀번호를 생성한다 (값은 화면/로그에 남기지 않는다)
#    예: node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"

# 2) backend/.env 의 DB_PASSWORD 를 새 값으로 교체한다 (에디터로 직접)

# 3) 컨테이너와 볼륨을 폐기하고 새 비밀번호로 재생성한다
docker compose down -v          # ⚠️ -v 는 DB 데이터를 삭제한다
docker compose up -d

# 4) 스키마와 시드를 다시 적용한다
npm run setup-db
npm run migrate:agent
npm run seed:survey

# 5) 확인
npm run verify:migration-scratch-db
```

`MARIADB_ROOT_PASSWORD` 는 **볼륨이 처음 초기화될 때만** 적용된다.
기존 볼륨을 남긴 채 `.env` 만 바꾸면 비밀번호가 바뀌지 않고 연결만 실패한다.

### 방식 B — 데이터 보존 회전 (fixture 유지)

`.env` 와 DB 계정 비밀번호를 **원자적으로** 바꿔야 한다. 순서가 어긋나면 백엔드가 DB 에 붙지 못한다.

```bash
cd backend

# 1) 현재 비밀번호로 컨테이너에 접속해 root 비밀번호를 변경한다
#    (비밀번호를 명령행 인자로 넘기지 말고 프롬프트 입력을 쓴다 — 셸 히스토리 방지)
docker exec -it bloomdent-mariadb mariadb -u root -p

#    MariaDB 프롬프트에서:
#    ALTER USER 'root'@'%' IDENTIFIED BY '<새 비밀번호>';
#    ALTER USER 'root'@'localhost' IDENTIFIED BY '<새 비밀번호>';
#    FLUSH PRIVILEGES;

# 2) 즉시 backend/.env 의 DB_PASSWORD 를 같은 새 값으로 교체한다

# 3) 백엔드를 재시작하고 연결을 확인한다
npm run dev        # "✅ MariaDB 연결 성공!" 확인

# 4) compose 파일의 MARIADB_ROOT_PASSWORD 는 이제 새 .env 값을 참조하므로
#    다음 볼륨 초기화 때 자동으로 일관된다. 별도 수정 불필요.
```

**롤백**: 3)에서 연결이 실패하면 `.env` 를 이전 값으로 되돌리기 전에
1)의 `ALTER USER` 를 이전 값으로 되돌린다. 두 곳이 항상 같아야 한다.

### 회전 후 검증 체크리스트

- [ ] `npm run dev` → "MariaDB 연결 성공"
- [ ] `npm run verify:migration-scratch-db` 통과
- [ ] `npm run dev:reset-e2e:check -- --user-id 4` 가 정상 조회 (dry-run)
- [ ] 새 비밀번호가 `git status` 에 잡히는 파일 어디에도 없는지 확인
- [ ] 셸 히스토리(`~/.bash_history`, PowerShell `ConsoleHost_history.txt`)에 남지 않았는지 확인

## 4. 회전 절차 — 운영 (GitHub Actions)

`backend/GITHUB_SECRETS_SETUP.md` 의 기존 절차를 따른다. 요약:

1. 운영 DB 에서 계정 비밀번호를 먼저 변경한다.
2. GitHub → Settings → Secrets and variables → Actions → `DB_PASSWORD` 를 새 값으로 업데이트한다.
3. 배포 워크플로를 재실행해 `.env` 가 새 값으로 재생성되도록 한다.
4. 애플리케이션 재기동 후 연결을 확인한다.

순서를 지키지 않으면 배포와 DB 사이에 비밀번호 불일치 구간이 생긴다.

## 5. Git history 에 남아 있음을 전제로 한 대응

**이 값은 `41e869b` 커밋에 영구히 남아 있다.** 파일을 고쳐도 히스토리에서는 사라지지 않는다.
`git log -p -- backend/docker-compose.yml` 로 누구나 이전 값을 볼 수 있다.

따라서 대응의 핵심은 **파일 정리가 아니라 값의 무효화(회전)** 다.

### 이번 단계에서 하지 않은 것

이번 작업에서는 `git filter-repo` / `filter-branch` / `force push` / history rewrite 를
**수행하지 않았다.** 지시된 범위 밖이며, 아래 영향이 크기 때문이다.

### force push 와 history rewrite 의 영향

| 영향 | 설명 |
| --- | --- |
| 모든 커밋 SHA 변경 | rewrite 지점 이후 전체 커밋 해시가 바뀐다 |
| 협업자 로컬 저장소 파손 | 다른 사람의 clone 은 divergent 상태가 되어 `git pull` 이 충돌한다. 각자 re-clone 하거나 `git rebase --onto` 로 수동 복구해야 한다 |
| 열린 PR 무효화 | base 가 사라져 PR 이 깨지거나 잘못된 diff 를 표시한다 |
| 태그 / 릴리스 | 기존 태그가 사라진 커밋을 가리키게 된다 |
| CI 캐시 / 배포 이력 | 커밋 SHA 기반 캐시와 배포 기록이 무효화된다 |
| 포크 / 미러 | GitHub 포크와 미러에는 **옛 커밋이 그대로 남는다.** rewrite 로도 완전 제거가 안 된다 |
| GitHub 서버 측 잔존 | dangling 커밋이 GC 전까지 `?w=1` 형태 URL 로 접근 가능할 수 있다. GitHub Support 에 GC 요청이 필요할 수 있다 |

**결론: 회전이 rewrite 보다 항상 먼저다.** 값이 무효화되면 히스토리에 남아도 위험이 없다.

### 개인 저장소에서 향후 history 를 정리하는 절차

이 저장소는 개인 개발용이고 협업자가 없다. 정리를 원한다면 **회전을 먼저 끝낸 뒤**,
별도 승인을 받아 아래 순서로 진행한다.

```bash
# 0) 사전 조건
#    - 비밀번호 회전이 이미 끝났을 것
#    - 열린 PR 이 없을 것
#    - 협업자가 없거나 전원에게 공지했을 것

# 1) 전체 백업 (되돌릴 수 없는 작업이다)
git clone --mirror <원격> backup-before-rewrite.git

# 2) git-filter-repo 설치 (filter-branch 는 느리고 오류가 잦아 권장하지 않는다)
pip install git-filter-repo

# 3) 값 치환 규칙 파일을 만든다 (이 파일 자체를 커밋하지 않는다)
#    replacements.txt 예시 형식:
#      <옛_비밀번호>==>REDACTED
git filter-repo --replace-text replacements.txt

# 4) 원격 재설정 후 force push
git remote add origin <원격>
git push --force --all
git push --force --tags

# 5) 사후 조치
#    - 모든 로컬 clone 을 폐기하고 re-clone
#    - 포크가 있으면 삭제 요청
#    - GitHub Support 에 dangling 커밋 GC 요청
#    - replacements.txt 와 backup-before-rewrite.git 을 안전하게 폐기
```

> 이 절차는 **아직 실행하지 않았다.** 실행하려면 별도 승인이 필요하다.

## 6. 재발 방지

이번 작업에서 적용한 것:

- `docker-compose.yml` 에서 fallback 실제값 제거 → `${VAR:?...}` 로 fail-closed 전환
- `backend/.env.example` 에 placeholder 만 유지 (실제 값 0건)
- 커밋 전 Secret 스캔 절차 (`docs/ENVIRONMENT.md` 및 보고 절차)

권장 후속:

- `gitleaks` 또는 `git-secrets` pre-commit hook 도입
- GitHub Push Protection / Secret Scanning 활성화
- compose·k8s·CI 설정에서 `:-` 기본값에 비밀값을 넣지 않는 규칙을 코드리뷰 체크리스트에 추가
