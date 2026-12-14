# ESP8266 스마트 시계 클라우드 제어 템플릿

기존 스마트 홈 대시보드 화면을 유지하면서 Vercel 웹 페이지/API와 Supabase 데이터베이스를 통해 시계 상태를 전달하고 명령을 중계합니다. PC와 시계가 같은 Wi-Fi에 있을 필요는 없지만, 시계는 인터넷에 연결돼 있어야 합니다.

## 접근 방식과 보안

이 버전에는 계정이나 로그인 화면이 없습니다. 사용자가 선택한 공개 방식이므로 사이트에 접속할 수 있는 누구나 시계를 조회하고 제어할 수 있습니다. 주소를 숨기는 것만으로는 접근이 제한되지 않습니다. 공개 제어가 부담되면 배포 전에 API 접근 보호를 추가하세요.

Supabase 서비스 역할 키와 기기 토큰은 서버 환경변수로만 관리합니다. 이 값을 HTML, 펌웨어, 공개 저장소에 넣지 마세요. 브라우저는 Vercel API만 호출하고, 기기는 별도 토큰으로 상태를 전송합니다.

## 1. Supabase 준비

1. Supabase 프로젝트를 만들고 SQL Editor에서 `supabase/schema.sql`을 실행합니다.
2. Project Settings → API에서 프로젝트 URL과 `service_role` 키를 확인합니다. `service_role` 키는 비밀로 유지합니다.
3. 긴 기기 토큰을 생성합니다. 예: `python -c "import secrets; print(secrets.token_hex(32))"`

## 2. Vercel 배포

1. 가능하면 `cloud_control` 폴더만 별도 Git 저장소에 넣고, Vercel 프로젝트의 Root Directory로 선택합니다. 펌웨어 파일에는 Wi-Fi/API 설정이 포함될 수 있으므로 공개 저장소에 함께 올리지 마세요.
2. Vercel Project Settings → Environment Variables에 다음 항목을 추가합니다.
   - `SUPABASE_URL`: Supabase 프로젝트 URL
   - `SUPABASE_SERVICE_ROLE_KEY`: Supabase의 비밀 service role 키
   - `DEVICE_TOKEN`: 위에서 생성한 기기 토큰
3. 배포 후 사이트 주소를 기록합니다. 예: `https://your-clock.vercel.app`

`.env.example`은 변수 이름 참고용이며 실제 키를 넣어 커밋하지 마세요. API에는 명령 경로 허용 목록이 있지만, 공개 API이므로 악의적인 방문자의 명령·요청을 막지는 않습니다.

## 3. ESP8266 설정 및 업로드

1. Arduino IDE Library Manager에서 **ArduinoJson 6.21.5 이상**을 설치합니다.
2. `digital_clock` 폴더에 `cloud_config.local.h` 파일을 만들고 다음 값을 설정합니다. 이 파일은 `.gitignore`에 포함되어 있습니다.

   ```cpp
   #pragma once
   #define CLOCK_CLOUD_API_BASE "https://your-clock.vercel.app"
   #define CLOCK_DEVICE_TOKEN "위에서_생성한_동일한_기기_토큰"
   const char CLOCK_CLOUD_ROOT_CA_PEM[] PROGMEM = R"PEM(
   -----BEGIN CERTIFICATE-----
   Vercel 도메인의 TLS 인증서를 검증하는 루트 CA PEM
   -----END CERTIFICATE-----
   )PEM";
   ```

3. Vercel 도메인의 인증서 체인에서 루트 CA 인증서를 PEM으로 준비해 `CLOCK_CLOUD_ROOT_CA_PEM`에 넣습니다. 펌웨어는 인증서 검증에 실패하면 연결하지 않도록 되어 있습니다. 인증서가 갱신되거나 발급자가 바뀌면 루트 CA 설정도 확인해야 합니다.
4. `digital_clock.ino`를 ESP8266 NodeMCU에 다시 빌드·업로드합니다. 기존 Wi-Fi와 날씨 설정은 이 템플릿에서 변경하지 않습니다.

기기는 5초마다 상태를 올리고 대기 중인 명령을 가져옵니다. 연결이 실패하면 재시도 간격을 최대 60초까지 늘려 불필요한 반복 요청을 줄입니다. HTTPS 요청은 동기 방식이어서 응답이 늦을 때 기기 루프가 잠시 지연될 수 있습니다. 명령은 기기가 처리한 다음 확인 응답을 보내며, 웹 화면은 완료 응답을 기다린 후 상태를 갱신합니다. 대기 명령은 20개까지이며 초과 요청은 거부됩니다.

## 확인 방법

- 웹 페이지에 시계 상태가 나타나는지 확인합니다. 첫 상태는 ESP8266이 첫 클라우드 동기화를 완료한 뒤 표시됩니다.
- 마지막 기기 동기화가 30초 이상 지난 경우 웹 API는 상태를 오래된 것으로 보고 연결 실패를 표시합니다.
- 웹 화면에서 부저 테스트 등 동작을 보내고, 기기에서 실행되는지 확인합니다.
- Vercel Function Logs에서 API 오류를 확인하고, Supabase `clock_state`의 갱신 시각 및 `clock_commands`의 `acked_at`을 확인합니다.

실제 Vercel/Supabase 계정·환경변수·인증서가 아직 준비되지 않았으므로 이 템플릿 자체만으로는 원격 배포 및 하드웨어 연동 검증이 완료되지 않습니다.
