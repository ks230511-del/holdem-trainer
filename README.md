# 홀덤 상황 트레이너

랜덤 테이블(2~10인, 블라인드·스택·상대 성향)에서 AI 상대와 한 핸드를 플레이하고, 결정마다 승률·팟 오즈 기반 피드백과 AI 코치 대화를 제공하는 웹 앱입니다.

- `public/index.html`: 게임 페이지 (파일 하나로 동작). 랜덤 상황 모드와 9인 토너먼트 모드
- `src/worker.js`: Cloudflare Worker. 입장 코드가 있는 사람만 게임에 들어오게 하고, AI 코치 요청을 운영자의 Anthropic API 키로 대신 보냅니다. API 키는 브라우저로 전달되지 않습니다.

## 배포 (Cloudflare Workers, 무료 플랜으로 충분)

1. Cloudflare 계정을 만들고 대시보드에서 **Workers & Pages → Create → Import a repository**를 고릅니다.
2. GitHub을 연결하고 이 저장소(`holdem-trainer`)를 선택한 뒤, 설정은 기본값(배포 명령 `npx wrangler deploy`) 그대로 **Deploy** 합니다.
3. 배포된 Worker의 **Settings → Variables and Secrets**에서 다음을 추가합니다 (Type: Secret).
   - `ANTHROPIC_API_KEY`: Anthropic API 키 (https://console.anthropic.com/settings/keys)
   - `ACCESS_CODES`: `이름:코드,이름:코드` 형식. 예) `민수:river77,지훈:ace-high`
4. 주소(`https://holdem-trainer.<계정>.workers.dev`)를 열고 입장 코드로 로그인합니다.

입장 코드를 추가하거나 빼려면 `ACCESS_CODES`만 고치면 되고, 뺀 코드는 바로 막힙니다.

## 각자의 API 키로 쓰기

플레이어가 피드백 화면의 "AI 코치 설정"에 자기 Anthropic API 키를 저장하면, 코치 질문이 그 사람의 키로 브라우저에서 바로 Anthropic API에 전송되고 요금도 그 사람에게 청구됩니다. 운영자 키(`ANTHROPIC_API_KEY`)를 설정하지 않으면 각자 키를 넣은 사람만 코치를 쓸 수 있습니다.

## 비용 관리

- 게임과 자동 피드백은 브라우저 안에서만 돌아서 비용이 없습니다. 비용은 AI 코치 질문에서만 생깁니다 (기본 모델 `claude-haiku-5-5`, 질문 1회 약 1~2원).
- Anthropic 콘솔의 **Limits**에서 월 지출 한도를 꼭 걸어두세요.
- 코드별 하루 질문 수 제한(기본 30회)을 쓰려면 Cloudflare에서 KV 네임스페이스를 만들고 `wrangler.jsonc`의 `kv_namespaces` 주석을 풀어 ID를 넣으세요. 한도는 변수 `DAILY_LIMIT`로 바꿀 수 있습니다.
- 다른 모델을 쓰려면 변수 `MODEL`을 설정하세요.

## 로컬 실행

`.dev.vars`에 위 변수들을 넣고 `npm install && npm run dev`.

피드백은 휴리스틱(성향별 범위 가정 + 몬테카를로 승률)이며 솔버 결과가 아닙니다.
