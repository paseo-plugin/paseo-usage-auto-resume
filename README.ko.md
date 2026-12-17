# Usage Auto Resume

**한도 리셋을 기다리는 일은 맡겨두세요.**

사용 한도로 멈춘 [Oh My Pi](https://github.com/can1357/oh-my-pi)(OMP) 에이전트가 같은 대화에서 미완료 작업을 이어가도록 요청하는 [Paseo](https://paseo.sh) 플러그인입니다. 한도가 리셋되기를 기다렸다가 “계속해”를 보내러 돌아올 필요가 없습니다. Labs를 켜면 업스트림이 과부하를 알렸을 때 턴을 다시 시도할 수도 있습니다.

[English](README.md)

![날짜별 자동 재개 예약과 추가 지시, background agent, 스위치, 최근 활동](assets/auto-resume.png)

샘플 예약을 사용한 실제 Paseo 웹 화면입니다. 재개 예정인 작업과 확인 대기 중인 작업, 그리고 최근 재개가 어떻게 끝났는지 함께 볼 수 있습니다.

- **같은 대화에서 이어서.** Oh My Pi 에이전트가 사용 한도로 멈추면 재개가 자동으로 예약됩니다.
- **다음 일정을 한눈에.** 여러 업스트림과 작업공간의 재개 일정을 모아 봅니다. 데몬이나 플러그인을 재시작해도 예약은 유지됩니다.
- **필요할 때만 조절.** 재개를 건너뛰거나, 시각을 옮기거나, 지시를 덧붙이거나, 바로 재개하거나, 한 번의 재개에 다른 OMP 모델로 바꿀 수 있습니다.
- **사용량과 저장된 리셋 확인.** 로그인된 OMP 계정별 사용량 카드, OMP 대화 위의 quota pill, 90% 경고, 저장된 리셋 자동 사용 설정을 제공합니다.

## 필요한 것

- **Paseo 데몬과 앱 0.16.0 이상**, **Settings → Plugins**에서 플러그인 활성화
- 데몬 호스트에 로그인된 **Oh My Pi**, Paseo의 Oh My Pi provider 켜기(Paseo 기본값은 꺼짐), 그리고 절전 상태에 들어가지 않는 데몬 호스트

Oh My Pi는 모델마다 업스트림 provider(ChatGPT, Claude, OpenCode Go 등)로 요청을 보냅니다. 보내기 전에 `omp usage`가 해당 업스트림에 대해 보고하는 사용량 창을 확인하고, 사용량 보고가 없는 업스트림은 한도 안내를 따릅니다. `omp-reserve`처럼 `omp`를 확장하는 Paseo provider 프로필도 지원합니다. 그 밖의 Paseo provider의 에이전트는 재개하지 않습니다.

다른 에이전트가 생성한 서브에이전트는 재개하지 않습니다(서브에이전트는 상위 에이전트가 관리합니다).

## 설치

```bash
paseo plugin install github:agarwalbikram/paseo-usage-auto-resume
```

## 사용

1. 사이드바에서 **Auto Resume**를 여세요. 에이전트가 사용 한도에 걸리기 전까지는 목록이 비어 있습니다.
2. 평소처럼 에이전트를 사용하세요. 한도로 멈추면 목록에 재개 예약이 나타납니다.
3. 예약 시각이 되면 같은 대화에서 에이전트에게 이어서 진행하도록 요청합니다.

에이전트에게 직접 메시지를 보내거나 에이전트를 보관하면 재개 예약이 취소됩니다. 예약 시각에 에이전트가 권한 승인을 기다리고 있어도 취소됩니다.

목록의 각 예약에는 다음이 있습니다.

- **스위치:** 끄면 이번 재개를 건너뜁니다. 예정 시각 전에 다시 켤 수 있습니다.
- **+10m / 시각:** 10분 미루거나, 시각을 눌러 다른 시간을 입력합니다.
- **추가 지시(Extra instructions):** 이번 재개에 덧붙여 에이전트에게 전할 내용을 적습니다. 한 번만 전송됩니다.
- **열기:** 해당 대화로 이동합니다.

헤더의 스위치는 보이는 예약을 한꺼번에 끄거나 켭니다. 일정과 활동은 업스트림, 작업공간, 모델별로 필터링할 수 있습니다. 목록 아래 **Recent activity**는 최근 24시간 동안 재개가 어떻게 끝났는지, 지속 메시지를 얼마나 자주 보냈는지, 평균 대기 시간과 가장 잦은 한도 원인을 보여줍니다. **OMP usage**는 로그인된 OMP 계정별 사용량 창, 리셋 시각, 저장된 리셋을 보여주며 계정 이름은 Oh My Pi가 보고한 이메일입니다(플러그인 자체 화면에만 표시되고 로그에는 남지 않습니다). OMP 대화 위의 quota pill을 선택하면 대시보드가 열립니다. 계정의 사용량 창이 90%에 이르면 경고가 나타납니다.

**Settings**에서는 사용량 진단을 실행하거나 최근 세션이 쓰는 경로를 테스트하고, 재개할 OMP provider와 업스트림 계정을 고르고, 저장된 리셋 사용과 background agent를 제어하고, 재시도 지연·리셋 유예·시도 횟수를 설정하고, 스누즈와 UTC 조용한 시간으로 자동 재개를 일시 중지할 수 있습니다.

예약이 있는 대화에는 메시지 입력창 옆에 `Resume 21:45` 또는 `Retry 21:45` 같은 composer pill이 나타나며, 이를 누르면 메시지 입력창 옆의 Auto Resume 패널이 열립니다. 대화를 떠나지 않고 그 예약을 관리할 수 있고, 한도가 일찍 풀렸다면 **Resume now**로 바로 재개할 수 있습니다.

한도에 걸린 OMP 대화에서는 다음도 할 수 있습니다.

- **저장된 리셋 사용:** 제안되면 확인 후 사용합니다. 지금 크레딧 하나를 쓸 때만 확인하세요. 이어지는 메시지가 실패해도 차감은 되돌릴 수 없습니다.
- **저장된 리셋 자동 사용:** (**Use saved resets automatically** 설정, 기본값 꺼짐) 대기 중인 재개가 스누즈와 조용한 시간 밖에서 확인된 계정과 모델에 대해 5분 이상 더 기다려야 한다면 저장된 리셋 하나를 대신 사용하고 대화를 계속합니다. 예약 시각마다 한 번만 시도하므로 실패하거나 확정되지 않은 사용은 재시도하지 않고, 일반 재개는 예약대로 남습니다. 어느 경우든 알림을 받습니다.
- **다른 OMP 모델 시도:** 다른 업스트림의 모델을 고릅니다. **Switch and resume once**를 선택하면 대화가 해당 업스트림과 공유됩니다. 모델은 **Switch back** pill로 되돌릴 때까지(최대 24시간 또는 플러그인 재시작까지) 선택된 상태로 유지됩니다. 자동 재개는 다른 모델을 임의로 고르지 않습니다.

![한도로 멈춘 대화의 Auto Resume 패널: 미루기 버튼, 추가 지시, Resume now](assets/composer.png)

예약이 확인 대기 중이라고 나오면, 아직 계정이나 사용량을 확인하지 못했다는 뜻입니다. 표시된 시각에 다시 확인합니다.

## 설정

**Settings → Plugins → Usage Auto Resume**을 여세요. 플러그인 페이지에 설정이 있습니다.

![background agent 스위치와 Oh My Pi provider별 스위치가 있는 설정 화면](assets/settings.png)

- **Providers:** Oh My Pi provider 프로필(`omp`, `omp-reserve` 등)별로 자동 재개를 켜거나 끕니다. **Resume background agents**(기본값 꺼짐)는 Paseo가 목록에서 숨기는 에이전트와 백그라운드 워크스페이스의 에이전트도 포함합니다. 끄면 그 에이전트들의 대기 중인 예약이 취소됩니다.
- **Upstream accounts:** 업스트림 계정(ChatGPT, Claude, OpenCode Go 등)별로 켜거나 끕니다. 끄면 모든 프로필에서 그 계정의 대기 중인 예약이 멈춥니다.
- **Saved resets:** **Use saved resets automatically**(기본값 꺼짐)는 대기 중인 재개가 스누즈와 조용한 시간 밖에서 확인된 계정과 모델에 대해 5분 이상 더 기다려야 할 때 저장된 리셋 하나를 사용합니다. 사용은 되돌릴 수 없고, 예약 시각마다 한 번만 시도하며 시도가 실패하거나 사용이 확정되지 않으면 일반 재개는 예약대로 남습니다.
- **Schedule:** **Minutes after reset**(기본값 2), 정지당 **Max attempts**(기본값 24, 1~24), **Retry delays in minutes**(기본값 `15, 30, 60`). **Pause automatic resumes**에서 **Snooze until (UTC)** 또는 매일 반복되는 **Quiet hours**를 설정합니다(시각은 UTC 기준이며 자정을 넘을 수 있습니다. 시각을 비우면 꺼집니다).
- **Time display:** 화면, pill, 편집기, 토스트의 시각 표시를 Auto(기기 로케일), 12시간제, 24시간제 중에서 고릅니다.
- **Continue prompt:** 에이전트에게 보내는 메시지를 확인하고 바꿀 수 있습니다(최대 4,000자). **Reset to default**를 누르면 하위 에이전트까지 이어서 진행하도록 요청하는 기본 메시지로 돌아갑니다.
- **Usage diagnostics**와 **Session routes:** 로그인된 계정별 최신 OMP 사용량을 읽거나, 최근 에이전트 200개에서 경로별 최신 세션을 테스트합니다. 아무것도 전송하지 않습니다.
- **Labs:** **Retry after a provider overload**(기본값 꺼짐)는 업스트림이 과부하를 알린 턴을 약 3분, 10분, 25분 후 최대 3번 다시 시도하며 사용자 지정 Continue prompt는 무시합니다. 사용 한도를 먼저 확인하고, Labs를 끄면 대기 중인 과부하 재시도가 취소됩니다.

## 업데이트

```bash
paseo plugin update usage-auto-resume
```

## 제거

```bash
paseo plugin remove usage-auto-resume
```

플러그인 설정도 함께 지워집니다. 예약과 최근 기록은 Paseo 홈(기본값 `~/.paseo`)의 `plugin-data/usage-auto-resume`에 남으니, 함께 지우려면 이 폴더를 삭제하세요.

## 내 데이터

- 데몬 호스트에서 에이전트 상태, 최근 한도 안내, 최근 프롬프트를 보낸 시각, 최근 세션 경로, provider 설정과 세션 실행 정보를 읽습니다. 세션 실행 정보에는 경로 설정과 인증 정보 환경 변수의 존재 여부만 담기며 인증 정보 값은 담지 않습니다.
- 사용량 확인은 데몬 호스트에서 Oh My Pi가 이미 가진 인증 정보로 `omp usage --json`을 실행합니다. 저장된 리셋은 `omp usage reset`으로 조회·사용하고, 짧은 모델 id는 `omp models --json`으로 확인합니다. 로그인 토큰은 플러그인이 읽거나 저장하거나 로그에 남기지 않으며, 확인 과정은 모델 턴을 사용하지 않습니다. 계정 이메일은 플러그인 자체 화면에만 표시되고 로그에는 남지 않습니다.
- 예약, 추가 지시, 바꾼 Continue prompt는 데몬 호스트에 저장합니다. 추가 지시는 전송한 뒤 지웁니다. 예약과 기록은 `$PASEO_HOME/plugin-data/usage-auto-resume`에, 설정은 `$PASEO_HOME/plugin-settings/usage-auto-resume`에 있습니다.
- 재개 메시지는 직접 보내는 메시지처럼 Paseo를 거쳐 기존 에이전트에게 전달됩니다.

## 더 보기

정확한 동작 규칙과 문제 해결은 [동작·데이터 접근 안내](docs/behavior.md)에, 기여 방법은 [개발·레지스트리 제출 안내](docs/development.md)에 있습니다. 상세 안내는 영어로 제공합니다. 질문과 문제는 [GitHub Issues](https://github.com/agarwalbikram/paseo-usage-auto-resume/issues)에 남겨주세요.

## 출처와 라이선스

[babo-jeonguk](https://github.com/babo-jeonguk/paseo-usage-auto-resume)의 Usage Auto Resume을 바탕으로 합니다. [MIT](LICENSE). [서드파티 고지](THIRD_PARTY_NOTICES.md)를 참고하세요. [chat-resume](https://github.com/panrafal/paseo-plugins/tree/main/chat-resume), [paseo-continuity](https://github.com/keefeere/paseo-continuity), [paseo-limits](https://github.com/ortschun/paseo-limits), [paseo-defer](https://github.com/tomgrin10/paseo-defer)를 참고했습니다.
