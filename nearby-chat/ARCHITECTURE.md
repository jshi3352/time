# 동네톡 · 구조 설계 (ARCHITECTURE)

위치 기반 동네 오픈채팅 프로토타입의 구조와, 집에 두는 개인 홈서버로 옮길 때의 3단계 로드맵입니다.

- 라이브: <https://jshi3352.github.io/time/nearby-chat/>
- 성격: **프로토타입 1단계** — 화면·상태·안전장치의 동작을 실제로 확인하는 단계. 서버 없이 브라우저(`localStorage`)만 사용합니다.
- 회원가입: **1단계 데모와 2단계 실서버 모두 필수** — Google 로그인(데모는 데모 Google 계정) + 닉네임·프로필 확인을 마쳐야 채팅방 조회·입장·메시지 작성·방 만들기가 가능합니다. `나중에 할게요` 같은 건너뛰기는 없습니다(1절 「회원가입 필수」, 2.1절 「회원가입 필수 정책」).

---

## 1. 지금(1단계) 구조

```
nearby-chat/
  index.html            한 화면짜리 앱 셸 (홈 / 내 채팅 / 내 정보 / 채팅방 오버레이 + 시트 10종)
  styles.css            디자인 토큰과 전체 스타일 (모바일 우선, max-width 430px)
  app.js                상태·저장·렌더·이벤트 (프레임워크 없음, 의존성 0)
  admin.html            운영 관리자 페이지 (대시보드·신고·방·회원·공지/금칙어·구글 로그인 설정, 별도 경로)
  admin.css             관리자 페이지 레이아웃 (PC 사이드바 / 모바일 상단 탭)
  admin.js              관리자 페이지 로직 (같은 localStorage 를 읽고 씀)
  manifest.webmanifest  PWA 설치 정보 (standalone, 테마 컬러)
  sw.js                 서비스워커 (정적 자산 네트워크 우선 + 오프라인 폴백, 캐시 v7 · Web Push push/notificationclick 핸들러 포함)
  icon.svg / icon-*.png 앱 아이콘 (maskable 포함)
```

### 데이터 (localStorage `dongnetalk.v1`)

| 키 | 내용 |
| --- | --- |
| `profile.nick` | 내 닉네임 (기본 `동네주민`) |
| `profile.photo` | 내 프로필 사진 (`data:image/jpeg;base64,…`, 160×160) 또는 `null`(기본 아바타) |
| `profile.onboarded` | 시작하기(회원가입) 완료 여부 — `true`여야 앱 이용 가능(방 입장·방 만들기·채팅 전송). `false`면 시작하기 시트가 뜨고 닫을 수 없음(배경 클릭·ESC 막힘) |
| `profile.google` | 데모 Google 계정 연결 정보 `{email, name, at, demo}` 또는 `null` |
| `profile.tags[]` | 내 관심사 태그 (최대 3개, `산책`·`맛집`·`운동`·`동네소식`·`취미`·`반려동물` 중) — 내 정보와 방·토크 카드에 표시 |
| `profile.pushEnabled` | 답장·댓글 알림 켜짐 여부(내 정보 토글). `profile.pushAt` 은 켠 시각 |
| `mutedRooms{roomId}` | 이 방만 답장 알림 끔 `{at, title}` — 방 `⋮` 메뉴의 `이 방 알림 끄기/켜기` |
| `areaKey`, `areaMode` | 현재 동네(`cheonan-seobuk` 등) / `gps`·`manual` |
| `rooms[]` | 내가 만든 방 `{id, areaKey, cat, title, intro, radius, d, dong, members, maxMembers, tags, ownerMe, host, created}` — `maxMembers`는 `null`(제한 없음) 또는 2~100 정수, `tags`는 관심사 태그 배열(최대 3개), `host`는 `{uid, nick, photo}` |
| `msgs{roomId:[]}` | 내가 보낸 메시지 + 시뮬레이션 응답 `{id, uid, nick, text, img, ts, demo}` |
| `blocked[]` | 차단 목록 `{uid, nick, at}` — 모든 방에서 즉시 숨김 |
| `kicked{roomId:[]}` | 방장이 내보낸 사용자 — 그 방에서만 숨김 |
| `reports[]` | 신고 기록 `{id, uid, nick, reason, roomId, roomTitle, at, msgId, msgText, contextMsgs, status, result, resolvedAt}` — `contextMsgs`는 신고 시 자동 첨부된 맥락 대화 최대 5건 `[{id, uid, nick, text, ts, mine, target}]`, `status`는 `pending`/`resolved` |
| `talks[]` | 내가 올린 동네 토크 `{id, areaKey, title, text, tags, dong, d, ts, uid:'me', nick}` — `d:0`은 내 동네(내 위치) |
| `talkComments{talkId:[]}` | 토크 댓글 `{id, uid, nick, text, ts}` |
| `talkRooms{talkId}` | 토크에서 연 대화방 id 연결 (다시 누르면 같은 방을 엶) |
| `joined{}` | 참여한 방 (내 채팅 탭) |
| `demoBase{}` | 데모 메시지의 기준 시각 |
| `notice` | 라운지 공지 문구 (관리자 페이지에서 설정, 홈 상단·광역 라운지에 표시) |
| `bannedWords[]` | 금칙어 목록 (메시지 전송 시 검사, 관리자 페이지에서 관리) |
| `authConfig` | 관리자 페이지에서 저장한 Google OAuth 설정 `{enabled, clientId, clientSecret, redirectUri, adminEmails}` — 데모 단계에서는 브라우저 `localStorage`에만 저장. `clientSecret`은 저장 후 화면에 평문으로 다시 표시하지 않고 `설정됨 · ••••••`로만 보여 줌 |
| `moderation.hiddenMsgs[]` | 관리자가 숨김/삭제한 메시지 id 목록 |
| `moderation.suspended{}` | 이용 정지 회원 `{uid: {nick, at}}` — 모든 방에서 메시지 숨김 |
| `moderation.closedRooms{}` | 강제 종료한 방 `{roomId: {at, title}}` — 목록·내 채팅에서 숨김 |
| `moderation.log[]` | 관리자 조치 기록 `{id, at, kind, text}` (대시보드 최근 활동) |

같은 브라우저에서 `index.html`과 `admin.html`을 함께 열면, 한쪽에서 바꾼 내용이 `storage` 이벤트로 다른 쪽에 새로고침 없이 바로 반영됩니다. 관리자 페이지에서 구글 로그인 설정을 저장하면 열려 있는 `index.html`의 시작하기 시트와 내 정보에 `Google 계정으로 계속하기` 버튼이 새로고침 없이 바로 나타나거나 사라집니다.

데모 방·데모 메시지·데모 토크는 코드 안의 시드 데이터(`DEMO_ROOMS`, `DEMO_TALKS`)이고, 시드 자체는 저장하지 않습니다. 실제로 저장되는 것은 내가 쓴 메시지와 시뮬레이션 응답, 내가 올린 토크·댓글, 그리고 차단·신고·강퇴·참여 기록입니다.

### 정원(최대 인원)

| 단계 | 동작 |
| --- | --- |
| 방 만들기 | `최대 인원` 칩 — `제한 없음`·`4명`·`8명`·`15명`·`30명`·`직접 입력`(2~100명 숫자 입력). 기본값은 `제한 없음` |
| 저장 | `rooms[].maxMembers` — `null`이면 제한 없음, 정수면 그 값이 정원 |
| 표시 | 정원이 있으면 `현재/최대명`(예: `1/8명`, `12/15명`), 없으면 `N명`. 홈 방 카드와 채팅방 헤더가 같은 규칙 |
| 정원 마감 | `members >= maxMembers`이고 아직 들어가지 않은 방은 카드에 `정원 마감` 배지 + `마감` 상태로 보이고, 누르면 "정원이 찼어요" 안내만 뜨고 들어가지지 않음 |
| 데모 | 데모 방 일부에 시드 정원을 넣어 마감 상태를 바로 볼 수 있게 함(예: `불당동 아침 산책 메이트` 6/6) |

### 프로필 사진 · 방장(방을 만든 사람) 표시

| 단계 | 동작 |
| --- | --- |
| 시작하기(회원가입) | 첫 진입 시 시트가 뜨며 **회원가입 필수**(`나중에 할게요` 없음). 닉네임 + `사진 등록`(`<input type="file" accept="image/*">`)으로 기기 사진 선택, 미리보기·`사진 변경`·`기본 아바타` 되돌리기, `동네톡 시작하기`(또는 관리자가 켠 경우 `Google 계정으로 계속하기`)로 가입 완료. 시트 바깥(배경) 클릭·ESC로는 닫히지 않습니다 |
| 사진 줄이기 | 고른 사진을 **가운데 정사각형 크롭** 후 Canvas로 **160×160 JPEG(0.82)** DataURL로 만들어 저장 (12MB 초과·이미지 아닌 파일은 안내 후 거절) |
| 저장 위치 | `profile.photo` — 브라우저 `localStorage`에만. 서버로 보내지 않음 |
| 내 정보 | 프로필 사진을 눌러도 등록·변경 가능. 사진이 있으면 `사진 변경`·`기본 아바타` 버튼이 보이고, 기본 아바타로 바꿀 때는 확인을 받습니다 |
| 방 만들기 | 새 방은 만든 사람의 닉네임·사진을 `host`로 함께 저장. 내가 만든 방은 나중에 사진을 바꾸면 방장 사진도 함께 바뀜 |
| 채팅방 | 헤더 아래 **방장 바**에 방장 프로필 사진 + 닉네임 + `방장` 배지(내 방은 초록, 남의 방·데모는 인디고)·`내가 만든 방`/`이 방을 만든 이웃`. 방장이 쓴 말풍선에는 `방장` 태그와 같은 사진 |
| 방 목록·내 채팅 | 카드마다 방장 아바타 + 닉네임을 보여 주고, 내가 만든 방은 내 사진이 그대로 반영 |
| 데모 방 | 시드 첫 메시지 작성자를 방장으로 보고, 사진이 없으면 닉네임 해시 색의 그라데이션 아바타로 채움(빈 이미지 없음) |

### 동네 토크 · 관심사 태그 · 거리/정렬

| 기능 | 동작 | 저장 |
| --- | --- | --- |
| 홈 모드 세그먼트 | 홈 상단 `오픈채팅방` / `동네 토크` 세그먼트로 전환. 토크 모드에서는 방 목록·라운지·카테고리 필터를 숨기고 토크 피드를 보여 줌 | 화면 상태(`homeMode`) |
| 동네 토크 피드 | 방을 새로 파지 않아도 짧은 한 줄 글(제목 선택 + 내용 + 관심사 태그 + 동네·거리대 + 작성 시각 + 댓글 수)을 올림. 동네마다 데모 토크를 시드로 넣어 자연스럽게 보임(`DEMO_TALKS`) | `talks[]` (내 글), 시드는 코드 |
| 토크 상세 · 댓글 | 토크 카드를 누르면 상세 시트가 열려 내용·태그·거리대·댓글을 보고 댓글을 달 수 있음. 댓글도 사기 패턴·금칙어 검사를 거침 | `talkComments{talkId}` |
| 토크 → 대화방 | 상세 시트의 `이 주제로 대화방 열기`로 해당 주제·태그·거리대의 대화방을 바로 만들어 열어 줌(이미 있으면 같은 방을 다시 엶). 태그를 카테고리로 매핑 | `talkRooms{talkId}` → `rooms[]` |
| 관심사 태그 | `산책`·`맛집`·`운동`·`동네소식`·`취미`·`반려동물` 칩을 시작하기(회원가입)·방 만들기·토크 작성·내 정보에서 최대 3개까지 선택. 방 카드·토크 카드·내 정보에 `#태그` 표시. 비어 있는 방은 카테고리 기본 태그를 사용 | `profile.tags`, `rooms[].tags`, `talks[].tags` |
| 반경 필터 | 홈 필터 `전체` / `500m 이내` / `1km 이내` / `3km 이내` — 방 목록과 토크 피드 모두에 적용 | 화면 상태(`filters.radius`) |
| 정렬 | `가까운 순`(거리 오름차순, 동거리면 최신순) / `최근 활동순`(방=마지막 메시지 시각, 토크=글·댓글 중 최신 시각) | 화면 상태(`filters.sort`) |
| 관심사 필터 | `관심사 전체` + 태그 칩으로 방·토크를 태그로 걸러 봄. 카테고리 필터는 방 목록 전용 | 화면 상태(`filters.tag`) |

### 위치 처리 (프라이버시 우선)

1. **GPS** — `navigator.geolocation`으로 현재 좌표를 받습니다. 권한 거부·시간 초과면 조용히 실패하고 기존 동네를 유지하며 안내 문구만 띄웁니다.
2. **동네 매핑** — 좌표를 **이 기기 안에서만** 6개 동 중심점과 비교해(하버사인) 가장 가까운 동을 고릅니다. 좌표를 외부 API로 보내지 않습니다(역지오코딩 API 미사용). 25km 안에 동이 없으면 "가까운 동네를 찾지 못했어요"로 안내합니다.
3. **표시** — 화면·메시지 어디에도 좌표나 도로명 주소를 쓰지 않습니다. 오직 `성정동 · 500m 이내`, `두정동 · 1.2km` 같은 **동네 이름 + 거리대**만 노출합니다.
4. **지역 이동 테스트** — 시트에서 동네를 직접 고를 수 있습니다(천안 서북구 성정동, 천안 동남구 청수동, 서울 강남구 역삼동, 서울 마포구 서교동, 부산 해운대구 우동, 대전 서구 둔산동). 동네마다 데모 방·접속자 수가 따로 있어 "다른 동네에서 쓰는 느낌"을 확인할 수 있습니다.

### 안전장치 (1단계 필수)

| 기능 | 동작 | 저장 |
| --- | --- | --- |
| 신고 | 메시지 `⋮`(또는 길게 누르기) → 사유 5종 선택 → 접수. 접수 시 신고 메시지 앞뒤 맥락(최근 대화 최대 5건)을 `contextMsgs`로 자동 저장. 관리자 페이지에서 처리하면 내 정보의 신고 내역에 `검토 대기`/`처리 완료(… )` 배지로 표시 | `reports[]` (`contextMsgs` 포함) |
| 사기 패턴 자동 차단 | 메시지·토크·토크 댓글에 `텔레그램`, `라인`, `선입금`, `계좌`, `입금`, `조건`, `카톡 아이디/카톡ID`, `외부 메신저 유도`, `금전 유도`, `외부 링크` 패턴이 있으면 전송/등록을 막고 빨간 경고(`사기 의심 표현이 감지돼 전송을 막았어요 · “…” — 선입금·계좌 이체·외부 메신저 유도는 사기 위험이에요.`)를 띄움. `온라인·오프라인·타임라인` 같은 일반 단어의 ‘라인’은 제외 | 없음(차단만) |
| 안전 배너 | 채팅방 상단·동네 토크 상단에 `선입금·외부 메신저 유도는 사기 위험` 배너를 배치(닫히지 않는 안내) | 없음 |
| 관리자 신고 스냅샷 | 관리자 신고 관리 카드의 `최근 대화 스냅샷 N건`을 펼쳐서 신고 메시지 앞뒤 맥락(닉네임·본문·시각, 신고 메시지 강조)을 확인 | `reports[].contextMsgs` |
| 관리자 숨김·종료·정지 | `admin.html`에서 메시지 숨김(방에서 사라짐), 방 강제 종료(목록·내 채팅에서 사라짐, 열려 있던 방은 닫힘), 회원 정지(모든 방에서 메시지 숨김) | `moderation.*` |
| 운영 공지 | `admin.html` 공지·안전 설정에서 저장 → 홈 상단 공지 배너와 광역 라운지 상단 문구에 반영 | `notice` |
| 금칙어 | `admin.html`에서 등록한 금칙어가 메시지에 들어가면 전송 시 "사용할 수 없는 표현이 들어 있어 보낼 수 없어요" 안내 후 차단 | `bannedWords[]` |
| 차단 | 확인 후 즉시 모든 방에서 해당 사용자 메시지 숨김, 상단에 "숨긴 메시지 N개 · 관리" 표시 | `blocked[]` |
| 방장 강퇴 | 내가 만든 방에서만 노출. 그 방에서만 숨김 | `kicked{roomId}` |
| 차단 해제 | 내 정보 → 차단 목록 → 해제 (즉시 복원) | `blocked[]` |
| 초기화 | 내 정보 → 모든 기록 초기화 (확인 후) | `localStorage` 삭제 |

시뮬레이션 응답은 방 안에서 `데모` 라벨로, 데모 방은 목록에서 `데모 체험` 배지로 구분합니다. 실제 사용자와 섞이지 않게 하는 표시입니다.

### 관리자 페이지 (`admin.html`, 데모)

일반 사용자 화면(`index.html`)과 분리된 별도 경로입니다. 같은 `localStorage`(`dongnetalk.v1`)를 읽고 써서 실제로 연동됩니다.

| 탭 | 내용 |
| --- | --- |
| 대시보드 | 열린 방 수, 신고 대기 건수, 등록 회원(데모) 수, 숨긴 메시지 수 / 최근 활동 요약(신고·방 생성·관리자 조치) / 안전 설정 요약 |
| 신고 관리 | `index.html`에서 접수된 신고가 상태 필터(전체·대기·처리 완료)로 표시. 신고 카드에 `최근 대화 스냅샷 N건`(접수 시 자동 첨부된 앞뒤 맥락 최대 5건, 신고 메시지 강조)을 펼쳐 볼 수 있음. `처리 완료(무혐의)`·`메시지 숨김`·`방 강제 종료`·`작성자 이용 정지`·`대기로 되돌리기` 실행 → `index.html`에 즉시 반영 |
| 채팅방 관리 | 내가 만든 방 + 데모 방 전체 목록(방장 사진·닉네임·동네·인원·정원). `강제 종료`/`종료 해제`, 내 방은 `방 삭제` |
| 회원 관리 | 내 프로필 + 데모/참여 회원 목록(구글 연동 예정 배지, 아바타·닉네임·아이디), 검색·상태 필터, `이용 정지`/`정지 해제` |
| 공지·안전 설정 | 라운지 공지 문구 저장/지우기, 금칙어 추가·삭제(쉼표로 여러 개 추가) |
| 구글 로그인 설정 | 구글 로그인 사용 토글, Google Client ID, Client Secret(마스킹 입력·저장 후 `설정됨 · ••••••`·초기화), 현재 origin 기반 추천 Redirect URI(복사 버튼), 관리자 이메일(`ADMIN_EMAILS`, 쉼표 구분). `저장하고 바로 반영` 시 유효성 검사 후 상태 배지(`연동 준비됨`/`미설정`, 데모 배지)를 즉시 갱신 |

- 화면 상단에 **데모 안내 배너**: 서버 연결 전이라 이 기기의 `localStorage` 기준으로 동작한다는 점, 실서버에서는 구글 로그인 후 `role = admin` 계정만 들어올 수 있다는 점을 명시합니다.
- **보안 원칙**: `admin.html`에는 관리자 계정·비밀번호를 적어 두지 않습니다. 데모는 로그인 없이 열리지만 이 브라우저의 `localStorage`만 바꾸므로 다른 기기·다른 사람의 데이터에는 영향이 없습니다. 실제 서버 데이터가 붙는 순간부터는 아래 3절의 서버 인증이 필수입니다.
- 파일에는 `noindex` 메타를 두고, 일반 사용자 화면(`index.html`)에는 관리자 링크를 노출하지 않습니다.

### 회원가입 필수 (1단계 데모 · 2단계 실서버 공통)

| 구분 | 1단계 (지금 GitHub Pages 데모) | 2단계 이후 (홈서버 실서버) |
| --- | --- | --- |
| 가입 | **필수** — 첫 진입 시작하기 시트에서 닉네임·사진을 넣고 `동네톡 시작하기`(또는 데모 `Google 계정으로 계속하기`)로만 완료 (`profile.onboarded = true`) | **필수** — Google 로그인 후 닉네임·프로필 확인까지 마쳐야 가입 완료 (`users.onboarded_at`) |
| 건너뛰기 | 없음 — `나중에 할게요` 제거. 시트 바깥(backdrop) 클릭·ESC로도 닫히지 않음 | 없음 — 비회원·미가입 상태로는 입장 불가 |
| 참여 | `profile.onboarded !== true`면 방 입장·방 만들기·채팅 전송·탭 이동이 열리지 않고 시작하기 시트가 유지됨(클라이언트 검사). 모든 기록 초기화(`localStorage` 삭제) 후에도 시트가 다시 뜸 | 방 목록·방 상세 조회, 방 입장, 메시지 작성, 방 만들기, 신고 모두 서버 `requireAuth`(로그인 + `onboarded_at` 확인) 통과 필요 |
| 익명 토큰 | 없음 — 가입해야만 `localStorage` 기록이 생김 | `device_token`만으로 채팅하는 흐름 없음 (계정 기록 이어받기 보조 식별자로만) |

### 한계 (정확히)

- 회원가입은 1단계 데모에서도 필수입니다(시작하기 시트를 마쳐야 이용). 다만 서버가 없는 데모라 강제는 브라우저(`app.js`)에서 하고, 실서버에서는 3절의 `requireAuth`가 서버에서 강제합니다.
- 실시간이 아닙니다. 다른 기기와 대화가 오가지 않고, 새 메시지는 그 기기의 `localStorage`에만 남습니다.
- 신고는 이 기기에 기록되고, 관리자 페이지(`admin.html`)에서 처리할 수 있습니다. 실제 운영팀 검토·자동 제재·다중 사용자 신고 큐는 서버 단계에서 붙습니다.
- 관리자 페이지도 데모입니다. 로그인 없이 열리고 이 기기의 `localStorage`만 다룹니다(다른 사람 데이터 미영향). 실서버 연결 시 3절의 구글 로그인 + `role === 'admin'` 검사로 교체합니다.
- 사진은 채팅 첨부 640px·JPEG 0.72, 프로필 사진 160px·JPEG 0.82로 줄여 저장합니다. 저장 공간이 부족하면 안내 후 저장되지 않을 수 있습니다.
- 프로필 사진도 이 기기의 `localStorage`에만 있습니다. 다른 기기·다른 사용자에게는 보이지 않습니다(서버 단계에서 계정 사진으로 이전).
- 데모 방의 인원·접속자 수는 화면용 상수입니다. 정원 판정도 이 기기의 숫자로만 계산합니다(서버 단계에서는 입장 트랜잭션에서 검사).
- 알림은 **이 기기의 테스트 알림 + 앱 안 배너**까지만 동작합니다. 실제 상대방 답장으로 앱이 닫힌 상태에서 오는 알림은 서버(Web Push)가 있어야 하며, 5절 설계대로 홈서버에 붙입니다. 브라우저 알림 권한을 허용하지 않으면 기기 알림은 오지 않고 앱 안 배너로만 알려 줍니다(아이폰은 홈 화면에 추가해야 기기 알림이 옵니다).

---

## 2. 구글 로그인(Google OAuth 2.0) 무료 가입 구조

비밀번호를 따로 받지 않고 **구글 계정으로만 가입·로그인**합니다. Google Cloud Console의 OAuth 2.0 클라이언트 ID(웹 애플리케이션)는 **개인 프로젝트로 무료 생성**할 수 있고, 별도 결제·사업자 등록·유료 심사가 필요 없습니다. `openid email profile` 기본 스코프만 쓰므로 민감/제한 스코프 심사도 없습니다(동의 화면에 앱 이름·도메인·개인정보 처리방침 URL을 채우고, 테스트 중에는 테스트 사용자에 본인 계정을 넣고 실사용 전 '프로덕션'으로 전환).

### 2.1 회원가입 필수 정책 (1단계 데모 · 2단계 실서버 공통)

- **가입 = 서비스 이용 조건**: 1단계 데모와 2단계 실서버 모두 **회원가입이 필수**입니다. `나중에 할게요` 같은 비회원 건너뛰기는 두지 않습니다.
- **1단계 데모(지금 GitHub Pages)**: 첫 진입 시 `동네톡 시작하기` 시트가 뜨고 `profile.onboarded = true`가 될 때까지 닫히지 않습니다(배경(backdrop) 클릭·ESC 막힘, `나중에 할게요` 버튼 없음). 완료 방법은 ① 닉네임·사진 입력 후 `동네톡 시작하기` 또는 ② 관리자가 구글 로그인을 켰을 때 `Google 계정으로 계속하기`(데모 계정)입니다. `onboarded !== true`면 방 입장(`openRoom`)·방 만들기(`openCreate`)·채팅 전송·탭 이동·지역 이동이 열리지 않고 시작하기 시트가 유지됩니다. `내 정보 → 모든 기록 초기화`나 `localStorage` 초기화 후에도 시트가 다시 떠서 다시 가입해야 합니다.
- **2단계 실서버 출시 기준**:
  1. Google 로그인(OAuth 2.0) → 최초 1회 **닉네임·프로필 확인 단계**(닉네임 입력, 프로필 사진 선택 또는 기본 아바타) → `users.onboarded_at` 기록 → 가입 완료.
  2. 가입을 마치기 전에는 채팅방 목록·상세 조회, 방 입장, 메시지 작성, 방 만들기, 신고, 차단 등 **모든 참여 API와 WebSocket 연결이 막힙니다**(`401 login_required` / `409 profile_required`). 프론트는 로그인·가입 화면만 보여 주고 다른 기능을 열지 않습니다.
  3. 서버의 `requireAuth` 미들웨어가 세션 쿠키로 `req.user`를 채우고 로그인·가입 완료(`onboarded_at`)·이용 상태(`active`)를 매 요청 검사합니다(3절 「서버 미들웨어」). 화면 숨김은 보안이 아닙니다.
  4. 익명 `device_token`만으로 채팅하는 흐름은 두지 않습니다. `device_token`은 1단계 데모 기록을 첫 로그인 계정에 이어 붙이는 보조 식별자로만 남기고 인증 수단으로 쓰지 않습니다.
  5. 공개(비로그인 허용) 경로는 정적 파일, `/api/auth/google`·`/api/auth/google/callback`, `/api/auth/providers`, `/api/auth/me` 뿐입니다. 나머지 사용자·관리자 API는 전부 인증이 필요합니다.

### 로그인 흐름 (Authorization Code + PKCE, 서버 콜백 방식)

```
[브라우저] ──① GET /api/auth/google──> [홈서버 Node]
  ← ② 302 https://accounts.google.com/o/oauth2/v2/auth
        ?client_id=GOOGLE_CLIENT_ID
        &redirect_uri=https://talk.example.com/api/auth/google/callback
        &response_type=code&scope=openid%20email%20profile
        &state=<random>&code_challenge=<S256>&code_challenge_method=S256
[브라우저] ──③ 구글 로그인·동의──> [Google]
  ← ④ 302 https://talk.example.com/api/auth/google/callback?code=...&state=...
[홈서버]   ──⑤ POST https://oauth2.googleapis.com/token (code + code_verifier)
              → access_token, id_token
           ──⑥ id_token 서명 검증(Google JWKS) + iss/aud/exp 확인
              → google_sub, email, name, picture
           ──⑦ users upsert (google_sub 기준) → 세션 쿠키 발급
  ← ⑧ 302 / — 가입 미완료(onboarded_at 없음)면 가입 확인(닉네임·프로필) 화면으로
```

- `state`는 브라우저 쿠키/세션에 저장해 콜백에서 비교(CSRF 방지), PKCE `code_verifier`도 함께 보관.
- 세션 쿠키: `HttpOnly; Secure; SameSite=Lax; Path=/` (HTTPS 필수), 만료 30일. 세션은 서명된 쿠키 또는 `sessions` 테이블.
- 구글 액세스 토큰은 저장하지 않습니다(로그인 확인용으로만 사용). 비밀번호를 받지 않으므로 유출 위험이 없습니다.

### 관리자 페이지에서 Google OAuth 키 설정 · 서버 즉시 반영

관리자 페이지가 OAuth 키를 바꾸면 서버를 다시 시작하지 않고도 바로 OAuth 라우트에 적용합니다.

```
[관리자 admin.html]
  ── PUT /api/admin/auth-config ──> [홈서버 Node]
       { enabled, google_client_id, google_client_secret,
         redirect_uri, admin_emails }
         │  ① requireAdmin (세션 + role='admin')
         │  ② 유효성 검사 + Origin/CSRF 검사
         │  ③ google_client_secret 은 AES-256-GCM 등으로 암호화
         ▼
   PostgreSQL app_settings
     key = 'google_oauth'
     value = { enabled, google_client_id, google_client_secret_enc,
               redirect_uri, admin_emails, updated_at, updated_by }
         │  ④ 저장 성공 후 메모리 캐시 무효화
         ▼
   OAuth 라우트(/api/auth/google, /callback)가 다음 요청부터 새 값을 읽음
         │
         └─ WS broadcast { type: 'auth_config_updated' } / GET /api/auth/providers
```

- **저장소**: DB `app_settings` 테이블(또는 기존 `settings` 테이블의 `google_oauth` 행). 저장 필드는 `google_client_id`, 암호화된 `google_client_secret`, `redirect_uri`, `admin_emails`, `enabled`입니다.
- **API**: `GET /api/admin/auth-config`는 Client Secret을 절대 평문으로 돌려주지 않고 `google_client_secret_set: true`와 마스킹 상태만 반환합니다. `PUT /api/admin/auth-config`에서 Client Secret을 비우거나 생략하면 기존 암호문을 유지하고, 새 값을 보낸 경우에만 교체·암호화합니다. `POST /api/admin/auth-config/secret`(또는 PUT의 `clear_secret: true`)로 초기화합니다.
- **암호화 키**: `AUTH_CONFIG_ENC_KEY`(32바이트, 서버 `.env`만)로 암호화하며 복호화된 Client Secret은 토큰 교환 요청 직전에만 메모리에서 사용하고 로그·응답·DB 평문으로 남기지 않습니다.
- **즉시 반영**: 서버는 `auth_config`를 작은 인메모리 캐시로 읽고, `PUT` 성공 시 캐시를 비웁니다(또는 요청마다 DB의 최신 행을 읽음). 따라서 재시작 없이 다음 `GET /api/auth/google`부터 새 `client_id`, `redirect_uri`, `enabled`가 적용됩니다. `enabled=false`면 `/api/auth/google`은 `503 google_login_disabled`를 반환하고 `/api/auth/providers`는 `{google:{enabled:false}}`를 내려 프론트가 버튼을 숨깁니다.
- **프론트 즉시 반영**: 실서버에서는 `/api/auth/providers`를 페이지 로드 때 읽고, 관리자 저장 후 WS `auth_config_updated`를 받으면 시작하기 시트·내 정보의 `Google 계정으로 계속하기` 버튼을 다시 그립니다. 지금 데모에서는 같은 효과를 `localStorage`의 `authConfig`를 `storage` 이벤트로 감지해 구현합니다.
- **데모 주의**: 현재 `admin.html`은 서버가 없어 `clientSecret`을 브라우저 `localStorage`에만 저장합니다. 화면에는 저장 후 평문 전체를 다시 표시하지 않지만, 이 값은 기기 소유자가 브라우저 저장소를 열면 볼 수 있으므로 **실제 운영 키는 데모 페이지에 넣지 말고 홈서버 연결 후 서버 암호화 저장소로만 입력**합니다.

### Google Cloud Console 설정

| 항목 | 값 |
| --- | --- |
| OAuth 동의 화면 | 앱 이름 `동네톡`, 사용자 지원 이메일, 앱 도메인·승인된 도메인에 `talk.example.com`(홈서버 도메인). GitHub Pages 데모에서도 로그인을 붙이면 `jshi3352.github.io` 추가 |
| OAuth 2.0 클라이언트 ID (웹 애플리케이션) | 승인된 자바스크립트 원본: `https://talk.example.com` / 승인된 리디렉션 URI는 아래 |
| 운영 Redirect URI | `https://talk.example.com/api/auth/google/callback` — Cloudflare Tunnel hostname(`talk.example.com` → `http://localhost:3000`)과 **같은 도메인**이어야 함 |
| 로컬 개발 Redirect URI | `http://localhost:3000/api/auth/google/callback` (구글은 localhost만 http 허용) |
| 비밀 값 (`.env`, 커밋 금지) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `SESSION_SECRET` |

- 도메인이 바뀌면 Console의 **승인된 리디렉션 URI**에 새 콜백 URL을 추가하고 `.env`의 `GOOGLE_REDIRECT_URI`도 함께 바꿉니다. 리디렉션 URI는 프로토콜·호스트·경로·슬래시까지 정확히 일치해야 합니다.
- Cloudflare Tunnel로 HTTPS가 붙으면 `talk.example.com`이 곧 공개 도메인입니다(4절 터널 설정 참고).

### `users` 테이블 (구글 로그인 반영)

```sql
create table users (
  id uuid primary key default gen_random_uuid(),
  google_sub text unique,              -- 구글 계정 고유 ID (ID 토큰의 sub)
  kakao_sub text unique,               -- 추후 카카오 로그인용 (지금은 null)
  device_token text unique,            -- (선택) 1단계 데모 기록 이어받기 보조 식별자 — 채팅 인증에는 쓰지 않음
  email text unique,
  nickname text not null,              -- 구글 name 또는 사용자가 바꾼 닉네임
  avatar_url text,                     -- 구글 picture 또는 업로드 사진
  onboarded_at timestamptz,            -- 닉네임·프로필 확인(필수 가입) 완료 시각 — null이면 참여 API 막힘
  role text not null default 'user' check (role in ('user','admin')),
  status text not null default 'active' check (status in ('active','suspended')),
  suspended_at timestamptz,
  created_at timestamptz default now(),
  last_login_at timestamptz
);
create index users_google_sub_idx on users (google_sub);
```

- 첫 구글 로그인: `google_sub`로 조회 → 없으면 생성(`email`, `nickname = name`, `avatar_url = picture`). 이어서 **닉네임·프로필 확인 단계**를 1회 거쳐 `onboarded_at`을 기록해야 가입이 완료됩니다. 이 단계를 마치지 않은 계정은 `409 profile_required`로 참여 API가 막힙니다. 이 기기에 1단계 데모 기록(`device_token`)이 있으면 그 행에 `google_sub`·`email`을 붙여 닉네임·사진·참여 기록을 이어받을 수는 있지만, 기기 토큰만으로 채팅하는 흐름은 두지 않습니다.
- 이미 다른 구글로 로그인한 기기에서 새로 로그인하면 기기 토큰은 새 계정으로 교체하고, 방장 표시는 `rooms.owner_id → users.avatar_url`로 해결합니다.
- 개인정보 최소화: 이메일·닉네임·프로필 사진만 저장, 좌표/주소는 저장하지 않음, 비밀번호 없음. `email`은 관리자 판별(`ADMIN_EMAILS`)과 계정 안내에만 사용합니다.

### 추후 카카오 로그인 무료 추가

- 카카오 Developers에서 앱을 무료로 만들고 **카카오 로그인** 활성화 → REST API 키, Redirect URI `https://talk.example.com/api/auth/kakao/callback`, 동의 항목은 닉네임·프로필 사진부터 시작(이메일 제공은 비즈 앱 사업자 정보가 필요할 수 있어 필수로 두지 않음).
- 서버는 `/api/auth/:provider`(google | kakao) 라우트로 파라미터화하고, 콜백에서 provider별 사용자 정보를 `users`의 `google_sub`/`kakao_sub`에 매핑합니다.
- 계정 연결: 같은 provider의 `*_sub`가 같으면 같은 계정. 이메일이 검증돼 있으면 기존 계정에 연결할지, provider별로 별도 계정을 둘지는 로그인 화면에서 안내합니다(초기에는 provider별 별도 계정이 단순·안전).

---

## 3. 관리자 권한 및 API 구조

### 관리자 지정

- **관리자 이메일 목록** — 기본값은 서버 환경변수 `ADMIN_EMAILS`(쉼표 구분, 소문자 비교, 예: `ADMIN_EMAILS=you@example.com,ops@example.com`)이고, 관리자 페이지에서 저장한 `app_settings.google_oauth.admin_emails`가 비어 있지 않으면 그 목록을 우선 적용합니다. `ADMIN_EMAILS`는 첫 관리자 부트스트랩·복구용 폴백으로만 쓰며 저장소·프론트엔드에는 적지 않습니다.
- 로그인/회원 조회 때 이메일이 유효한 관리자 목록에 있으면 `users.role = 'admin'`으로 승격(목록에서 빠지면 일반 `user`로 내림). 수동으로 DB `users.role`을 바꿔도 됩니다. 첫 관리자는 env로 부트스트랩한 뒤 관리자 페이지에서 목록을 관리합니다.
- 관리자 화면(`admin.html` / 서버의 `/admin`)은 로그인한 사용자의 `role`을 확인해서 보여 주고, **모든 관리자 API가 서버에서 다시 검사**합니다. 화면 숨김은 보안이 아닙니다. 관리자 계정·비밀번호를 HTML/JS에 하드코딩하지 않습니다.

### 서버 미들웨어 (예시)

회원가입은 필수이므로, 사용자 API는 공개 경로(정적 파일, `/api/auth/google`·`/callback`, `/api/auth/providers`, `/api/auth/me`)를 제외하고 **전부 `requireAuth` 뒤에** 둡니다.

| 사용자 API | 인증 |
| --- | --- |
| `GET /api/areas/:dong/rooms` · `GET /api/rooms/:id` (방 조회) | `requireAuth` 필수 |
| `POST /api/rooms` (방 만들기) | `requireAuth` 필수 |
| `POST /api/rooms/:id/join` (방 입장) | `requireAuth` 필수 |
| `GET/POST /api/rooms/:id/messages` (채팅 조회·작성) | `requireAuth` 필수 |
| `POST /api/reports` · `POST /api/blocks` · `POST /api/blocks/:id/delete` (신고·차단) | `requireAuth` 필수 |
| `WS /ws?room=:id` (실시간 채팅) | 핸드셰이크에서 세션 쿠키 검사 — 미로그인 `close 4401`, 가입 미완료 `close 4409` |
| `/api/auth/*` (시작·콜백·providers·me), 정적 파일 | 공개(비로그인 허용) |

```js
// requireAuth: 세션 쿠키 → req.user — 로그인 + 회원가입 완료(onboarded_at) + 정지 여부를 매 요청 서버에서 검사
// 회원가입은 필수: 비로그인·가입 미완료 요청은 어떤 참여 API도 통과하지 못한다
async function requireAuth(req, reply) {
  const user = await getUserFromSession(req.cookies.sid);
  if (!user) return reply.code(401).send({ error: 'login_required' });
  if (user.status === 'suspended') return reply.code(403).send({ error: 'suspended' });
  if (!user.onboarded_at) return reply.code(409).send({ error: 'profile_required' });
  req.user = user;
}
async function requireAdmin(req, reply) {
  await requireAuth(req, reply);
  if (reply.sent) return;
  if (req.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
}

// 사용자(회원) API — 모든 참여 라우트에 requireAuth 필수 (공개 경로는 2.1절 참고)
app.register(async (member) => {
  member.addHook('preHandler', requireAuth);
  member.get('/api/areas/:dong/rooms', ...);          // 방 목록 조회
  member.get('/api/rooms/:id', ...);                  // 방 상세 조회
  member.post('/api/rooms', ...);                     // 방 만들기
  member.post('/api/rooms/:id/join', ...);            // 방 입장
  member.get('/api/rooms/:id/messages', ...);         // 메시지 조회
  member.post('/api/rooms/:id/messages', ...);        // 메시지 작성
  member.post('/api/reports', ...);                   // 신고
  member.post('/api/blocks', ...);                    // 차단
  // ... 그 밖의 모든 사용자 API
}, { prefix: '' });

// WebSocket: 핸드셰이크에서 세션 쿠키를 같은 규칙으로 검사(미로그인 close 4401, 가입 미완료 close 4409)

app.register(async (admin) => {
  admin.addHook('preHandler', requireAdmin);
  admin.get('/api/admin/dashboard', ...);
  admin.get('/api/admin/reports', ...);
  // ... 아래 표의 모든 관리자 API
}, { prefix: '' });
```

### 관리자 API 초안

| 메서드 · 경로 | 설명 |
| --- | --- |
| `GET /api/auth/me` | 로그인 사용자 `{id, email, nickname, avatar_url, role}` — 관리자 화면 접근 판단 |
| `GET /api/admin/dashboard` | 열린 방 수, 신고 대기 건수, 회원 수(정지 포함), 숨긴 메시지 수, 최근 활동 로그 |
| `GET /api/admin/reports?status=pending\|resolved` | 신고 큐(사유·신고자·대상·방·메시지·시각·`context_msgs` 맥락 대화 스냅샷) |
| `POST /api/admin/reports/:id/resolve` | `{action: 'dismiss' \| 'hide_message' \| 'close_room' \| 'suspend_user', note}` — 신고 처리 + 해당 조치를 한 트랜잭션으로 실행 |
| `POST /api/admin/reports/:id/reopen` | 신고를 다시 대기 상태로(이미 실행한 조치는 유지) |
| `GET /api/admin/rooms?filter=all\|open\|closed` | 방 목록(방장·동네·인원·정원·상태) |
| `POST /api/admin/rooms/:id/close` · `/reopen` | 방 강제 종료(`rooms.closed_at`) / 종료 해제 |
| `DELETE /api/admin/rooms/:id` | 방 삭제(소프트 삭제 권장: `deleted_at`) |
| `GET /api/admin/users?q=&status=` | 회원 목록(역할·상태·최근 로그인) |
| `POST /api/admin/users/:id/suspend` · `/unsuspend` | 회원 이용 정지(`users.status='suspended'`, `suspended_at`) / 해제 |
| `GET /api/admin/settings/notice` · `PUT /api/admin/settings/notice` | 라운지·홈 공지 문구 조회/저장 `{text}` |
| `GET/POST /api/admin/settings/banned-words` · `DELETE /api/admin/settings/banned-words/:id` | 금칙어 목록 조회·추가·삭제 |
| `GET /api/admin/auth-config` · `PUT /api/admin/auth-config` | Google OAuth 설정 조회(비밀값 마스킹)·저장(`enabled`, `google_client_id`, 암호화된 `google_client_secret`, `redirect_uri`, `admin_emails`) — `app_settings`에 저장하고 서버 재시작 없이 OAuth 라우트·`/api/auth/providers`에 즉시 반영 |
| `GET /api/admin/audit-logs?limit=50` | 관리자 조치 이력 |

- 공통 에러: `401 login_required`, `403 forbidden`(관리자 아님)/`suspended`, `409 profile_required`(가입 미완료), `404 not_found`. 모든 변경 요청은 CSRF 토큰(또는 `SameSite=Lax` + Origin 검사) 검증.
- 실행 즉시 WebSocket `moderation` 이벤트로 접속 중인 클라이언트에 전파: `{type:'message_hidden', roomId, messageId}`, `{type:'room_closed', roomId}`, `{type:'user_suspended', userId}`, `{type:'notice_updated', text}`, `{type:'banned_words_updated'}`, `{type:'auth_config_updated'}`.
- 금칙어는 `POST /api/rooms/:id/messages`에서 서버가 한 번 더 검사해 `400 banned_word`로 거절(클라이언트 1차 검사는 지금 데모와 같은 즉시 안내용).
- **사기 패턴 필터(서버 2차 검사)** — 같은 `SCAM_PATTERNS`(텔레그램·라인·선입금·계좌·입금·조건·카톡 아이디·외부 메신저/금전 유도·외부 링크)를 `POST /api/rooms/:id/messages`, `POST /api/talks`, `POST /api/talks/:id/comments`에서 검사해 `400 scam_suspected`(감지 라벨 포함)로 거절하고, `moderation.log`에 자동 차단 기록을 남깁니다. 클라이언트 1차 차단은 즉시 안내용입니다.
- **신고 맥락 스냅샷** — `POST /api/reports` 접수 시 서버가 `messages`에서 신고 메시지 앞뒤 최대 5건을 읽어 `reports.context_msgs`(jsonb)에 복사 저장합니다(이후 원 메시지가 숨겨져도 증거 보존). `GET /api/admin/reports`가 이 스냅샷을 함께 내려주고 `admin.html`이 펼쳐서 표시합니다.
- **동네 토크 API** — `GET /api/talks?area=&radius=&tag=&sort=near\|active`, `POST /api/talks`, `GET /api/talks/:id/comments`, `POST /api/talks/:id/comments`, `POST /api/talks/:id/room`(토크 주제로 방 생성·연결). 반경 필터는 방 목록과 같은 `earthdistance`/PostGIS 반경 조회, `최근 활동순`은 `greatest(talks.updated_at, 마지막 댓글 시각)` 정렬입니다.

### 모더레이션용 DB 추가

```sql
alter table reports add column status text not null default 'pending' check (status in ('pending','resolved'));
alter table reports add column result text, resolved_at timestamptz, resolved_by uuid references users(id);
alter table messages add column hidden_at timestamptz, hidden_by uuid references users(id);
alter table rooms add column closed_at timestamptz, closed_by uuid references users(id), deleted_at timestamptz;
create table settings (key text primary key, value jsonb not null, updated_at timestamptz default now(), updated_by uuid references users(id));
create table banned_words (id bigserial primary key, word text unique not null, created_at timestamptz default now());
create table audit_logs (id bigserial primary key, admin_id uuid references users(id), action text not null, target_type text, target_id text, detail jsonb, created_at timestamptz default now());
create table app_settings (
  key text primary key,                       -- 예: 'google_oauth'
  value jsonb not null,                       -- {enabled, google_client_id, google_client_secret_enc, redirect_uri, admin_emails}
  updated_at timestamptz default now(),
  updated_by uuid references users(id)
);
```

---

## 4. 3단계 홈서버 로드맵

목표: 집에 둔 서버에서 실제 다중 사용자 채팅을 돌리고, 도메인·HTTPS는 Cloudflare Tunnel로 붙입니다. (집 서버가 준비되는 대로 2단계부터 진행)

### 2단계 · Node + WebSocket 실시간 채팅

```
[브라우저 PWA] ──HTTPS/WSS──> [Cloudflare Tunnel] ──> [Node (Fastify) + ws]
                                                          │
                                                    [PostgreSQL]
```

- **서버**: Node 20 + Fastify, `ws`로 WebSocket. 방 단위 채널(`room:{id}`)로 구독·브로드캐스트.
- **API 초안**
  - `GET /api/areas/:dong/rooms?radius=1000&cat=동네수다` — 반경·카테고리 필터
  - `POST /api/rooms` — 방 생성(제목·카테고리·반경·소개·최대 인원 `max_members`, 없으면 무제한)
  - `POST /api/rooms/:id/join` — 입장. 정원 검사는 `select count(*) … for update` 같은 트랜잭션으로 처리하고, 정원이 차면 `409 room_full`
  - `GET /api/rooms/:id/messages?before=<cursor>` — 커서 페이지네이션
  - `WS /ws?room=:id` — `message`, `typing`, `presence`, `moderation` 이벤트
- **인증 필수**: 위 API와 WebSocket 연결은 모두 `requireAuth`(로그인 + 가입 완료 `users.onboarded_at`) 뒤에 두고, 비로그인·가입 미완료 요청은 `401 login_required` / `409 profile_required`로 거절합니다. 익명 `device_token`만으로 채팅하는 흐름은 두지 않습니다(2.1절).
- **인증 (회원가입 필수)**: 2단계 홈서버부터는 **구글 로그인(Google OAuth 2.0, 무료) + 닉네임·프로필 확인**을 마친 회원만 사용할 수 있습니다. 익명 `device_token`만으로 시작·채팅하는 흐름은 두지 않으며, 가입 전에는 방 조회·입장·메시지 작성·방 만들기·신고가 모두 막힙니다(2.1절). 추후 카카오 로그인도 무료로 추가(2절 참고). 닉네임은 방마다 바꿀 수 있게.
- **위치**: 클라이언트가 좌표를 **동 단위로 바꾼 뒤** 전송(또는 서버에서 즉시 변환 후 좌표 폐기). 서버에는 좌표를 저장하지 않고 `dong_code`만 저장합니다.
- **프론트**: 지금의 `app.js`에서 저장 계층만 `localStorage → fetch/WS` 어댑터로 교체. 화면 코드는 그대로 재사용.

### 3단계 · PostgreSQL + 운영 기능

```sql
-- 핵심 테이블 초안 (관리자·모더레이션 컬럼과 users 전체 정의는 2·3절 참고)
create table areas (code text primary key, city text, district text, dong text, lat double precision, lng double precision);
create table users (
  id uuid primary key, google_sub text unique, kakao_sub text unique, device_token text unique,
  email text unique, nickname text not null, avatar_url text, onboarded_at timestamptz,
  role text not null default 'user', status text not null default 'active',
  suspended_at timestamptz, created_at timestamptz default now(), last_login_at timestamptz
);
create table rooms (
  id uuid primary key, area_code text references areas(code),
  category text not null, title text not null, intro text, radius_m int not null check (radius_m in (1000,3000,5000)),
  max_members int check (max_members is null or max_members between 2 and 100),  -- null = 제한 없음
  owner_id uuid references users(id), status text default 'open', created_at timestamptz default now(),
  closed_at timestamptz, closed_by uuid references users(id), deleted_at timestamptz
);
create table messages (
  id bigserial primary key, room_id uuid references rooms(id) on delete cascade,
  user_id uuid references users(id), body text, image_url text,
  created_at timestamptz default now(), deleted_at timestamptz,
  hidden_at timestamptz, hidden_by uuid references users(id)
);
create index messages_room_created_idx on messages (room_id, created_at desc);
create table blocks (user_id uuid, blocked_user_id uuid, created_at timestamptz default now(), primary key (user_id, blocked_user_id));
create table reports (
  id bigserial primary key, reporter_id uuid, target_user_id uuid, message_id bigint,
  room_id uuid, reason text, detail text, status text not null default 'pending',
  result text, resolved_at timestamptz, resolved_by uuid references users(id),
  created_at timestamptz default now()
);
create table room_kicks (room_id uuid, user_id uuid, by_user uuid, created_at timestamptz default now(), primary key (room_id, user_id));
create table settings (key text primary key, value jsonb not null, updated_at timestamptz default now(), updated_by uuid references users(id));
create table banned_words (id bigserial primary key, word text unique not null, created_at timestamptz default now());
create table audit_logs (id bigserial primary key, admin_id uuid references users(id), action text not null, target_type text, target_id text, detail jsonb, created_at timestamptz default now());

-- 관심사 태그 · 동네 토크 · 신고 맥락 스냅샷 · 사기 패턴 차단
alter table users add column interest_tags text[] not null default '{}';   -- 최대 3개: 산책·맛집·운동·동네소식·취미·반려동물
alter table rooms add column tags text[] not null default '{}';
alter table reports add column context_msgs jsonb not null default '[]';   -- 신고 시점 앞뒤 대화 최대 5건
create table talks (
  id bigserial primary key, area_code text references areas(code), user_id uuid references users(id),
  title text, body text not null, tags text[] not null default '{}',
  dong text, distance_m int not null default 0, hidden_at timestamptz, deleted_at timestamptz,
  created_at timestamptz default now()
);
create table talk_comments (
  id bigserial primary key, talk_id bigint references talks(id) on delete cascade, user_id uuid references users(id),
  body text not null, created_at timestamptz default now(), hidden_at timestamptz, deleted_at timestamptz
);
alter table rooms add column from_talk_id bigint references talks(id);
create index talks_area_created_idx on talks (area_code, created_at desc);
create index talk_comments_talk_created_idx on talk_comments (talk_id, created_at desc);
-- 사기 패턴 필터: 코드 상수(SCAM_PATTERNS)로 서버에서 검사하고, 자동 차단은 audit_logs(action='scam_blocked', detail={label, surface, user_id})에 기록
```

- **거리 계산**: `earthdistance`/`cube` 확장 또는 `ST_DWithin`(PostGIS)로 반경 조회.
- **모더레이션**: 신고 누적 임계치 → 자동 숨김 → 운영자 큐(관리자 API, 3절). 금칙어 필터, 링크·전화번호 마스킹, 이미지 업로드 검사. 욕설·스팸은 1차 자동, 2차 사람 확인.
- **남용 방지**: 계정당 방 생성 수 제한(예: 하루 3개), 메시지 레이트 리밋, 계정·IP 기준 중복 신고 억제.
- **미디어**: 사진은 서버 디스크/S3 호환 스토리지에 저장하고, 업로드 전 클라이언트에서 640~1280px로 축소(지금 프로토타입과 동일한 방식). 프로필 사진은 256~512px 한 장을 `users.avatar_url`에 두고, 방장 표시는 `rooms.owner_id → users.avatar_url`로 해결합니다.

### 3단계 · Cloudflare Tunnel 로 집에 있는 서버에 HTTPS 붙이기

1. 홈서버에 `cloudflared` 설치 후 `cloudflared tunnel create dongnetalk`.
2. `config.yml` — `ingress: [{hostname: talk.example.com, service: http://localhost:3000}, {service: http_status:404}]`.
3. DNS CNAME(`talk.example.com` → `<tunnel-id>.cfargotunnel.com`) 연결, `cloudflared service install`로 상시 실행.
4. 공유기 포트 포워딩 없이 HTTPS/WSS가 열립니다. 접근 제어가 필요하면 Cloudflare Access 정책 추가.
5. PWA `start_url`을 새 도메인으로 바꾸고, `manifest`·`sw.js`의 캐시 버전을 올려 재배포.

### 마이그레이션 순서 (짧게)

1. `app.js`의 저장 함수(`load`/`save`/`messagesOf`)를 `api.js` 어댑터로 분리 → 로컬/서버 모드 스위치.
2. 서버에 `rooms`·`messages` API와 WS 브로드캐스트 붙이고, 데모 시드를 DB 시드로 이관.
3. **구글 로그인(OAuth 2.0) 필수 가입** — `users` 테이블, `/api/auth/google`·콜백, 세션 쿠키, 닉네임·프로필 확인(`users.onboarded_at`). 이 단계에서 모든 참여 API·WebSocket에 `requireAuth`를 걸고, 익명 `device_token` 채팅 흐름은 두지 않습니다. Cloudflare Tunnel 도메인을 Redirect URI로 등록.
4. **관리자 API** — `ADMIN_EMAILS`·`role` 검사, 신고·방·회원·공지·금칙어·Google OAuth 설정(`GET/PUT /api/admin/auth-config`, `app_settings` 암호화 저장) 엔드포인트, `admin.html`의 localStorage 호출을 `/api/admin/*` 호출로 교체(화면 구조는 그대로 재사용).
5. 신고·차단·강퇴를 서버 판정으로 옮김(클라이언트 숨김은 즉시 반응용으로 유지).
6. 푸시 알림(Web Push) — `sw.js`의 `push`/`notificationclick` 핸들러는 이미 준비되어 있고, 서버 테이블·발송 조건은 5절을 그대로 따릅니다. 이어서 읽음 표시, 사진 업로드 순으로 확장.

---

## 5. 답장·댓글 푸시 알림 (Web Push · VAPID)

"상대방이 나중에 확인하고 답장할 때 알림이 오게" 하는 부분의 설계입니다. 1단계 데모에서는 **내 기기 알림 테스트 + 인앱 배너**까지 실제로 동작하고, 2단계 홈서버에서 아래 구조로 진짜 발송을 붙입니다. Web Push는 표준 API라 **유료 푸시 서비스 없이 무료**로 운영할 수 있습니다(VAPID 키도 서버에서 한 번 생성).

### 5.1 지금(1단계 데모)에서 실제로 동작하는 것

| 요소 | 동작 |
| --- | --- |
| `내 정보 → 답장·댓글 알림` | 브라우저 `Notification.permission` 을 `허용됨`/`미설정`/`차단됨`/`미지원` 으로 표시하고, 토글을 켜면 `Notification.requestPermission()` 으로 권한을 요청해 `profile.pushEnabled` 에 저장(켠 시각 `profile.pushAt`) |
| `답장 알림 테스트` | 권한이 허용되면 `ServiceWorkerRegistration.showNotification()`(없거나 실패하면 `new Notification()`)으로 실제 기기 알림을 띄우고, 권한이 없어도 **앱 상단 인앱 배너 + 카드 안 알림 미리보기 + 토스트**로 모양·문구를 확인할 수 있음 |
| 방 `⋮ → 이 방 알림 끄기/켜기` | `mutedRooms[roomId]` 에 저장하고 방 헤더에 `알림 꺼짐` 배지 표시. 오른쪽에 `켜짐`/`꺼짐` 상태를 같이 보여 줌 |
| 늦은 답장 시뮬레이션 | 내가 메시지를 보낸 뒤 6~9초 뒤에 이웃 답장이 도착. **그 방을 보고 있으면** 메시지만 추가하고 알림 없음(중복 방지), **다른 화면·다른 탭이면** 인앱 배너(누르면 그 방으로 이동) + 권한 허용 시 기기 알림. 음소거한 방이나 알림을 꺼 둔 경우(`profile.pushEnabled === false`)는 알림을 띄우지 않음 |
| 알림 클릭 → 방 이동 | 배너는 즉시 `openRoom()`, 기기 알림은 서비스워커 `notificationclick` → `?room=`/`?talk=` 로 기존 창 포커스·이동. 앱은 시작 시 `?room=`·`?talk=` 를 읽어 **가입 완료 상태면** 그 방/토크를 바로 연다(가입 전이면 가입을 마친 뒤 이어서 연다) |
| 서비스워커 | `sw.js` 캐시 `dongnetalk-v7`. `push`(JSON `{title, body, roomId, talkId, url}` → `self.registration.showNotification`), `notificationclick`, `pushsubscriptionchange` 핸들러가 들어 있어 서버만 붙이면 이 파일은 그대로 씀 |

데모 검증용으로 `window.__dongneTalk.lateReply(roomId)` 를 두었습니다. 6~9초를 기다리지 않고 늦은 답장을 즉시 도착시켜 알림을 확인할 때만 씁니다(화면 동작은 동일).

### 5.2 서버 테이블

```sql
-- 푸시 구독: 한 사용자가 여러 기기·브라우저를 가질 수 있습니다
create table push_subscriptions (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  endpoint text not null unique,          -- PushSubscription.endpoint (브라우저가 준 주소)
  p256dh text not null,                   -- 구독 공개키
  auth text not null,                     -- 구독 인증 시크릿
  user_agent text,                        -- 기기 구분·정리용
  created_at timestamptz default now(),
  last_seen_at timestamptz default now(),
  failed_count int not null default 0     -- 404/410 누적 → 삭제 대상
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);

-- 방별 알림 끄기 (앱의 mutedRooms{} 와 1:1)
create table muted_rooms (
  user_id uuid not null references users(id) on delete cascade,
  room_id uuid not null references rooms(id) on delete cascade,
  created_at timestamptz default now(),
  primary key (user_id, room_id)
);
```

### 5.3 VAPID 키 (무료)

`/srv/dongnetalk/.env`:

```
VAPID_PUBLIC_KEY=BD...      # 프론트로 내려도 되는 공개키
VAPID_PRIVATE_KEY=...       # 서버 밖으로 내보내지 않음
VAPID_SUBJECT=mailto:jshi516@gmail.com
```

- 발급: `npx web-push generate-vapid-keys` (또는 `node -e "console.log(require('web-push').generateVAPIDKeys())"`). 카드 등록·유료 심사 없이 무료입니다.
- 공개키는 `GET /api/push/key` 로 내려 `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` 에 씁니다.
- 키를 바꾸면 기존 구독이 전부 무효가 되므로, 키 교체 시 앱에서 다시 구독하고(`pushsubscriptionchange` 핸들러가 서버로 재등록) 안내 문구를 띄웁니다.

### 5.4 API 초안

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| `GET` | `/api/push/key` | 공개 VAPID 키 (비로그인 가능) |
| `POST` | `/api/push/subscribe` | `requireAuth`. `PushSubscription.toJSON()` + `user_agent` 를 upsert. 같은 endpoint 면 `last_seen_at` 갱신, 점유가 바뀌면 소유자 교체 |
| `DELETE` | `/api/push/subscribe` | 로그아웃·알림 끄기 시 endpoint 삭제 |
| `POST` | `/api/push/test` | 내 구독으로 테스트 알림 1건(데모의 `답장 알림 테스트` 와 같은 문구) |
| `GET/PUT` | `/api/rooms/:id/mute` | 방 알림 끄기/켜기 → `muted_rooms` |

### 5.5 발송 조건 (핵심)

새 메시지·댓글이 저장되면 같은 트랜잭션 밖에서 아래 순서로 대상자를 좁힙니다.

```
대상 = 그 방 참여자 중
  ① 보낸 사람 제외
  ② muted_rooms 에 없는 사람            -- 이 방 알림 끄기
  ③ push_subscriptions 가 있는 사람      -- 구독이 있는 기기
  ④ 지금 그 방 WebSocket(room:{id}) 에 접속 중인 사람 제외   -- 이미 읽고 있으니 알림 없음
  ⑤ 같은 사용자·같은 방 30초 쿨다운에 걸린 사람 제외
```

- **접속 여부는 presence 로**: `ws` 서버가 `room:{id}` 채널 구독자(온라인)를 메모리에 들고 있고, 발송 전에 그 목록과 비교합니다. 앱이 백그라운드로 내려가 WebSocket 이 끊기면 자동으로 알림 대상이 됩니다.
- **쿨다운**: 알림 폭주를 막기 위해 사용자·방 단위 30초 1건. 쿨다운 중에 쌓인 메시지는 알림을 새로 만들지 않고, 다음 알림 본문에 "외 N건" 으로 합칩니다.
- **payload**: `{"title":"동네톡 · 성정동 저녁 같이 먹을 사람","body":"성정동주민: 7시에 봬요","roomId":"...","url":"./?room=..."}` — `sw.js` 의 `push` 핸들러가 그대로 파싱합니다. `tag` 를 `dongnetalk-reply-{roomId}` 로 두면 같은 방 알림이 쌓이지 않고 교체됩니다.
- **실패 처리**: `web-push` 응답이 `404`/`410` 이면 그 구독은 죽은 것이므로 `push_subscriptions` 에서 삭제(또는 `failed_count` 증가 후 3회에 삭제). `429` 는 다음 발송으로 미룹니다.
- **발송 기록**: `audit_logs(action='push_sent', detail={user_id, room_id, status})` 로 남겨 "왜 알림이 안 왔는지" 를 추적합니다.
- **알림 권한·정책**: 권한 요청은 반드시 사용자가 토글을 누른 순간(제스처)에 합니다. iOS 16.4+ Safari 는 **홈 화면에 추가한 PWA** 에서만 Web Push 가 되므로 안내 문구에 그 사실을 적어 두었습니다. Android Chrome·데스크톱은 브라우저 권한만 있으면 됩니다.
- **읽음 처리와 함께**: 알림을 눌러 방에 들어오면 그 방의 마지막 읽은 시각을 갱신하고, 그 이전 메시지는 알림 대상에서 뺍니다(읽음 표시 단계에서 `room_reads(user_id, room_id, last_read_at)` 추가).

### 5.6 프론트 구독 코드 (서버 연결 시)

```js
// 앱 시작 시 — 이미 알림을 켠 사용자면 구독을 서버에 다시 등록
if (state.profile.pushEnabled && Notification.permission === 'granted') {
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await (await fetch('/api/push/key')).json();
  const sub = await reg.pushManager.getSubscription()
    || await reg.pushManager.subscribe({
         userVisibleOnly: true,
         applicationServerKey: urlBase64ToUint8Array(publicKey)
       });
  await fetch('/api/push/subscribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: sub.toJSON(), user_agent: navigator.userAgent })
  });
}
```

이 단계에서도 `profile.pushEnabled`·`mutedRooms` 는 그대로 UI 상태의 기준으로 쓰고, 서버에는 `push_subscriptions`·`muted_rooms` 로 같은 값을 반영합니다.

---

## 6. 디자인 원칙

- 흰 바탕 + 인디고 포인트(`#4C5BF0`), 카드 그림자는 얕게, 정보는 한 카드에 한 덩어리.
- 위치 정보는 "동네 + 거리대"만. 민감한 숫자(좌표)는 화면에 등장하지 않습니다.
- 초보자도 한눈에: 홈 → 방 목록 → 방 입장 → 대화. 방 만들기는 한 시트에서 제목·카테고리·반경·최대 인원·소개 다섯 가지만.
- 터치 타깃 38px 이상, 하단 탭은 safe-area 대응, `prefers-reduced-motion` 존중.
