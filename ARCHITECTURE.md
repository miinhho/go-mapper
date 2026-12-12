# Go ↔ TypeScript Content Mapper 아키텍처 검토

2026년 12월 12일 초기 설계 검토 기록입니다. 현재 사용법은 [README](README.md)에 있습니다.

## 결론

`import { Add } from "./math.go"`를 TypeScript에서 검사하고 `await Add(10, 20)`으로 네이티브 Go 함수를 호출하는 구조는 구현 가능하다. 핵심은 **같은 Go 함수 시그니처에서 가상 TypeScript 모듈, JavaScript 실행 래퍼, Go 호출 어댑터를 생성하는 것**이다. Content Mapper와 Node 로더는 각각 타입 검사와 런타임 로딩을 맡고, 호출은 Node가 수명 주기를 관리하는 로컬 Go 자식 프로세스에서 실행한다.

첫 검증 범위로 Node ESM, 하나의 `go.mod`, import 가능한 Go 패키지의 공개 최상위 함수, 단항 호출을 제안한다. Go 함수 본문은 일반 Go로 유지한다. 파일별 export 규칙과 아래의 타입 변환은 검증을 위한 설계 제안이다. ConnectRPC, gRPC, Protobuf 채택은 호출 지연과 생성·빌드 비용을 비교한 뒤 결정한다.

## 1. TypeScript Content Mapper의 API

- Microsoft의 최신 공식 릴리스 발표에서 확인한 대상은 TypeScript 7.1 RC다. `tsconfig.json`의 최상위 `contentMappers`에 `package`와 `extensions: [".go"]`를 등록한다. 패키지의 `package.json`에서 `typescript.contentMapper.exec`로 실행 명령을 제공한다. CLI는 `tsc --noEmit --runExternalCode`로 확인하며, VS Code에서는 7.1 언어 서비스와 워크스페이스 신뢰 및 매퍼 권한이 필요하다. [TypeScript 7.1 RC 발표](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/) · [Reylo 패키지 설정](https://github.com/reylosql/reylo/blob/main/package.json)
- 컴파일러가 프로세스를 띄우고, 표준 입출력에서 `Content-Length`로 프레임을 구분한 JSON-RPC로 `initialize`, `openProject`, `transform`, `closeProject`를 호출한다. 한 프로세스가 여러 프로젝트를 처리하므로 상태는 `projectHandle`로 구분한다. `transform`은 `fileName`, `content`, `projectHandle`을 받아 `extension`, `text`와 필요한 경우 `mappings`, `diagnostics`를 반환한다. `initialize`의 `protocolVersion`은 후속 PR에서 제거되었다. 매퍼는 검증 대상인 컴파일러의 계약에 맞춘다. [초기 프로토콜과 타입 정의](https://github.com/microsoft/typescript-go/pull/4712) · [프로토콜 후속 변경](https://github.com/microsoft/TypeScript/pull/63936) · [Reylo 프레이밍](https://github.com/reylosql/reylo/blob/main/src/rpc.ts)
- 가상 `.ts` 본문의 예는 `export declare function Add(a: number, b: number): Promise<number>;`이다. `utf-8`을 협상하면 Go의 바이트 오프셋으로 함수명을 원본에 연결할 수 있다. 정의 이동과 Go 오류 위치는 별도로 검증한다. 아래의 통과 조건은 우선 `--noEmit` 경로를 기준으로 한다. 7.1의 `outputExtensions`는 외부 빌드가 만드는 파일에 맞춰 출력 경로와 import를 조정하는 옵션이다. 실행용 `.go` 모듈의 JavaScript는 로더나 외부 빌드가 제공한다. [Content Mapper의 span map과 emit](https://github.com/microsoft/typescript-go/pull/4712) · [7.1 RC의 import 재작성 설명](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/#disabledynamicimportextensionrewriting) · [컴파일러의 매퍼 설정 소스](https://github.com/microsoft/TypeScript/blob/main/tsc/internal/contentmapper/contentmapper.go)
- Reylo의 `mapper.ts`와 `mapper-server.ts`는 분석 결과에서 가상 모듈을 만들며, `register.ts`와 `loader.ts`는 실행 모듈을 제공한다. Go 쪽에서도 엔트리 포인트는 각각 두되, Go 분석과 타입 변환을 공유한다. 컴파일러와 매퍼 사이의 JSON-RPC는 TypeScript가 정한 프로토콜이며 JavaScript에서 Go 함수를 호출할 때 사용할 전송 방식과 독립적이다. [Reylo 매퍼](https://github.com/reylosql/reylo/blob/main/src/mapper.ts) · [Reylo 분석 처리](https://github.com/reylosql/reylo/blob/main/src/mapper-server.ts) · [Reylo preload](https://github.com/reylosql/reylo/blob/main/src/register.ts) · [Reylo loader](https://github.com/reylosql/reylo/blob/main/src/loader.ts)

## 2. 파일 import와 Go 패키지

**파일은 공개 함수의 선택 단위이고, 패키지는 분석과 빌드 단위다.** 예를 들어 `math.go`의 `Add`는 같은 패키지의 `helpers.go`에 있는 비공개 헬퍼를 호출할 수 있다. `helpers.go`에서 선언된 다른 공개 함수는 `math.go` import에 포함시키지 않는 방식을 초기 규칙으로 제안한다. 파일마다 패키지 전체를 export하는 방식도 가능하지만 같은 패키지의 여러 파일이 서로 다른 모듈 경로로 동일 API를 제공하게 된다. 대표 파일을 통한 패키지 전체 import가 필요해지면 별도 문법을 검토할 수 있다. [Go 소스 파일과 패키지 규칙](https://go.dev/ref/spec#Source_file_organization)

1. `.go` 파일의 정규화된 경로에서 `packages.Load`의 `file=<절대 경로>`로 패키지를 찾는다. `packages.LoadSyntax`와 `NeedModule` 등의 필요한 플래그를 사용하고 `Package.Errors`, 원본 파일의 실제 포함 여부, `PkgPath`를 확인한다. `_test.go`, 현재 빌드 태그나 대상 OS에서 제외된 파일, `package main` 및 `command-line-arguments`로 해석되는 단독 파일은 첫 검증 범위에서 제외한다. `file=` 조회 결과 하나를 무조건 채택하면 ad hoc 패키지를 잘못 내보낼 수 있다. [go/packages API](https://pkg.go.dev/golang.org/x/tools/go/packages) · [파일 조회의 ad hoc 폴백 소스](https://github.com/golang/tools/blob/master/go/packages/golist.go#L2697)
2. `go/types`의 패키지 스코프에서 공개 `*types.Func`와 `*types.Signature`를 읽고, 선언 위치로 해당 파일의 함수를 선택한다. 매퍼가 받은 `content`는 필요할 때 `packages.Config.Overlay`에 넣어 편집 중인 파일에 반영한다. cgo 전처리 결과는 `CompiledGoFiles`와 원본 파일이 다를 수 있으므로 원본 위치를 복원할 수 있는지 확인한다. 최초 검증의 실행 빌드는 저장된 파일을 기준으로 한다. [go/types API](https://pkg.go.dev/go/types) · [go/packages의 소스 파일 필드와 overlay](https://pkg.go.dev/golang.org/x/tools/go/packages#Config)
3. 패키지 import 경로, 함수명, 인자·결과 타입과 위치를 담은 분석 결과를 공유한다. 같은 결과에서 가상 선언과 JS export, 실제 패키지를 import해 함수를 직접 호출하는 Go 어댑터를 만든다. 분석과 빌드에 동일한 `GOOS`, `GOARCH`, build tags, `CGO_ENABLED`, 모듈·워크스페이스 설정을 적용한다. Go 어댑터의 임시 빌드 위치는 `internal/` 패키지의 import 규칙과 로컬 `replace`의 기준 디렉터리를 보존해야 한다. 모듈 내부의 임시 빌드 패키지부터 검증하되, 제약상 import할 수 없는 패키지는 이유를 표시한다. [Go 모듈 레퍼런스](https://go.dev/ref/mod) · [Go의 internal import 검사](https://go.dev/src/cmd/go/internal/load/pkg.go)

네이티브 빌드는 표준 라이브러리와 일반 외부 모듈을 사용하는 패키지 본문을 그대로 실행할 수 있다. cgo 코드가 있으면 해당 플랫폼의 C 도구와 라이브러리도 필요하다. **함수 내부에서 사용할 수 있는 Go 기능**과 **TypeScript로 전달할 수 있는 함수 시그니처**의 범위는 각각 확인해야 한다. [Go 빌드 명령](https://pkg.go.dev/cmd/go#hdr-Compile_packages_and_dependencies) · [cgo 문서](https://pkg.go.dev/cmd/cgo)

## 3. 타입과 값의 경계

| Go 시그니처 또는 값 | TypeScript 후보 | 호출 계약 |
| --- | --- | --- |
| `bool`, `string` | `boolean`, `string` | 문자열은 유효한 Unicode 텍스트로 한정하는 방안을 제안한다. 임의 바이트는 바이트 타입으로 다룬다. |
| `int8`~`int32`, `uint8`~`uint32` | `number` | 호출 시 정수 여부와 타입별 범위를 검사한다. `Add(1.5, 2)`는 TypeScript에서 `number`이므로 런타임에서 거절한다. |
| `float32`, `float64` | `number` | 확장 시 `float32` 반올림과 `NaN`, 무한대, 음의 영의 처리 규칙을 고정한다. |
| `int64`, `uint64`, `int`, `uint` | `bigint` 우선 검토 | 64비트 값은 정밀도 보존이 필요하다. `int`와 `uint`의 범위는 대상 Go 환경의 `types.Sizes`로 판정한다. JSON 경로에서는 10진 문자열을 사용할 수 있다. |
| 반환 없음, `error`, `(T, error)` | `Promise<void>`, `Promise<void>`, `Promise<T>` | 마지막의 내장 `error`가 `nil`이 아니면 Promise를 reject한다. Go 함수 오류와 프로세스 종료·전송 오류는 호출자가 구분할 수 있어야 한다. |
| `[]byte`, `[]T`, `[N]T`, `map[string]T`, `struct`, `*T` | `Uint8Array`, 배열, 문자열 키 객체, 값 객체, `T \| null` 등 | 확장 과제. nil과 빈 값, 고정 길이, 구조체 필드·태그, 포인터의 값 복사 및 순환 참조 정책을 먼저 정한다. |

첫 검증은 `int32`, `bool`, `string`, 결과 한 개와 `(T, error)`로 충분하다. 서로 다른 값 여러 개의 반환, 제네릭, 메서드, 가변 인자, 인터페이스, 채널, 함수 값은 개별 규칙이 생긴 뒤 추가한다. 지원 가능한 export와 그 이유를 분석 결과에 기록하고, 지원되지 않는 함수의 호출을 묵시적으로 `any`로 허용하는 폴백은 두지 않는다. `context.Context`는 이후 선두 인자 주입과 `AbortSignal` 연결을 검토한다. 취소는 Go 코드가 context를 관찰할 때 실행 중단으로 이어진다. [Go 타입 명세](https://go.dev/ref/spec#Types) · [Go context](https://pkg.go.dev/context) · [ProtoJSON 값 표현](https://protobuf.dev/programming-guides/json/)

## 4. 런타임과 빌드 캐시

1. **로딩.** Node ESM의 경우 preload가 `module.registerHooks({ load })`를 등록하고 `.go` 파일 URL에서 가벼운 JS 모듈을 반환하는 경로를 우선 검증할 수 있다. 동기 훅에 `go build`를 넣으면 모듈 로딩 전체가 대기한다. 실행 래퍼를 준비하는 시점과 비동기 빌드·기동 시점을 분리하고, 첫 함수 호출에서 또는 명시적 준비 단계에서 자식 프로세스를 띄운다. 여러 `.go` import가 같은 빌드 결과를 가리키면 자식 프로세스도 공유할 수 있다. [Node 모듈 로더 훅](https://nodejs.org/api/module.html#moduleregisterhooksoptions) · [Reylo preload 구현](https://github.com/reylosql/reylo/blob/main/src/register.ts)
2. **실행.** 같은 빌드의 동시 첫 호출은 하나의 빌드와 기동을 기다린다. HTTP 후보라면 자식이 loopback의 빈 포트에 먼저 bind하고 준비 신호를 보낸 뒤 요청을 받는다. 준비 신호와 사용자 Go 패키지의 로그는 서로 다른 경로로 전달한다. 자식 종료 시 대기 중인 호출을 reject하고 다음 호출에서 새 프로세스를 기동할 수 있다. 이미 전달한 호출은 부작용이 있을 수 있으므로 자동 재시도하지 않는다. 종료 시 부모가 정리를 요청하고, 필요하면 자식이 부모와의 제어 파이프 EOF를 관찰하게 한다. [Node 자식 프로세스 API](https://nodejs.org/api/child_process.html) · [Go net.Listen](https://pkg.go.dev/net#Listen)
3. **캐싱.** 분석 캐시는 타입·export를 바꾸는 소스와 모듈 설정을 추적한다. 실행 캐시는 생성기 버전, Go 툴체인·빌드 설정, 함수 본문과 의존 패키지, `go:embed` 입력까지 고려한다. 초기에는 준비 시 `go build`를 호출해 Go 자체 캐시로 증분 빌드를 처리하는 쪽이, 프로젝트 장기 바이너리 캐시의 무효화를 직접 구현하는 것보다 단순하다. 래퍼와 바이너리를 함께 배포하거나 watch 모드에서 교체한다면 동일 빌드의 산출물인지 버전 또는 해시로 확인한다. Go 자체 캐시도 외부 C 라이브러리 변경은 감지하지 않는다. [Go 빌드 캐시](https://pkg.go.dev/cmd/go#hdr-Build_and_test_caching)
4. **편집기 갱신.** 다른 `.go` 파일이나 `go.mod`, `go.work`가 타입을 바꿀 수 있다. `dynamicConfig`와 `openProject`의 `configIdentity`, `watchedFiles`를 활용할 수 있지만, 기존 파일 변경, 새 Go 파일 추가, 열린 의존 파일의 저장을 각각 시험해야 한다. `transform`의 현재 파일 overlay가 전체 Go 패키지의 미저장 편집 상태를 제공한다고 가정하면 안 된다. 특히 열린 감시 파일 저장 시 갱신이 지연된 사례가 TypeScript에 보고되어 있다. [매퍼의 watch·incremental 계약](https://github.com/microsoft/typescript-go/pull/4712) · [TypeScript 감시 재현 사례](https://github.com/microsoft/TypeScript/issues/65084)

## 5. 내부 호출 브리지 비교

| 후보 | 이 프로젝트에 주는 이점 | 검증할 비용 |
| --- | --- | --- |
| ConnectRPC 단항 호출 | Connect 프로토콜은 HTTP/1.1로 동작한다. Go의 `net/http`에 핸들러를 붙이고, Node에서 `createClient`와 `createConnectTransport`를 쓸 수 있다. 오류와 시간 제한의 기존 API를 재사용한다. | Connect-ES의 일반 클라이언트에는 Protobuf 서비스 디스크립터가 필요하다. 바이너리와 JSON 모드 모두 Protobuf 스키마를 기준으로 한다. 생성 도구와 변환 어댑터 비용을 확인한다. |
| `grpc-go` + Node gRPC | 생성한 메시지와 서비스로 동일 함수 호출을 구현할 수 있다. gRPC의 상태 코드, deadline과 도구를 재사용한다. | 네이티브 gRPC는 HTTP/2, 메시지 프레이밍, 트레일러를 사용한다. 로컬 단항 호출에서도 클라이언트와 HTTP/2 연결을 관리한다. 실제 지연 우위는 측정 대상이다. |
| `net/http` + JSON 단항 호출 | Go 표준 라이브러리와 Node HTTP 클라이언트로 비교할 수 있다. 동일한 로컬 프로세스에서 Protobuf 생성 비용을 빼고 측정할 기준선이다. | 허용된 함수 호출, 값 검증, 오류 형식과 64비트 표현을 어댑터에서 정의해야 한다. |

Connect 서버가 gRPC도 받을 수 있으므로, 측정할 때는 **Connect HTTP/1.1**과 **gRPC HTTP/2**처럼 클라이언트가 실제 사용하는 프로토콜을 기록한다. connect-go v2 예제는 `connect.NewServer`에 생성된 서비스를 등록한 뒤 `connecthttp.Mount`로 HTTP에 연결한다. `connecthttp.WithCodecs`는 Go 측 확장점이며, Connect-ES의 표준 클라이언트는 Protobuf 디스크립터를 사용한다. [Connect 프로토콜](https://connectrpc.com/docs/protocol/) · [connect-go v2 예제](https://github.com/connectrpc/connect-go) · [connect-go v2 코덱 API](https://pkg.go.dev/connectrpc.com/connect/v2/connecthttp#WithCodecs) · [Connect-ES 클라이언트 소스](https://github.com/connectrpc/connect-es/blob/main/packages/connect/src/promise-client.ts) · [Connect의 Node 전송 소스](https://github.com/connectrpc/connect-es/blob/main/packages/connect-node/src/connect-transport.ts) · [grpc-go 서버 소스](https://github.com/grpc/grpc-go/blob/master/server.go) · [gRPC HTTP/2 명세](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md)

### Protobuf를 사용하는 경우

Go 시그니처를 분석해 함수별 요청·응답 메시지와 단항 메서드를 자동 생성할 수 있다. 예를 들어 `Add(a, b int32) int32`에서 `AddRequest`(정수 필드 두 개)와 `AddResponse`(결과 필드 한 개)를 만든다. Go 메시지와 Connect 핸들러는 `protoc-gen-go`와 `protoc-gen-connect-go`로, TypeScript 쪽 디스크립터는 `protoc-gen-es`로 생성하는 경로가 문서화되어 있다. 사용자는 `.proto`나 클라이언트 코드를 직접 작성할 필요가 없다. 계산에 필요한 인자 존재 여부, 필드 번호, `nil`과 빈 컬렉션의 차이는 어댑터에서 명시적으로 다룬다. 특히 Protobuf의 `repeated`에는 자체 필드 존재 여부가 없으므로 nullable 컬렉션을 그대로 표현하려면 래핑이 필요하다. [Connect Go 코드 생성](https://connectrpc.com/docs/go/getting-started/) · [Protobuf-ES 생성 안내](https://connectrpc.com/docs/web/generating-code/) · [Protobuf 필드 존재 여부](https://protobuf.dev/programming-guides/field_presence/)

고정된 `Invoke` 메시지로 모든 호출을 감싸는 방식도 비교할 수 있다. 생성량은 줄지만 개별 값의 해석과 검증이 자체 어댑터로 이동한다. 함수별 생성에서 외부 도구 설치가 실제 병목이라면 동적 디스크립터도 비교할 수 있다. Go의 `dynamicpb`에는 런타임 메시지 API가 있다. 다만 이 경우 두 언어의 디스크립터 구성과 Go 변환 코드는 여전히 필요하다. [Go dynamicpb API](https://pkg.go.dev/google.golang.org/protobuf/types/dynamicpb) · [Connect-ES 서비스 디스크립터 사용](https://github.com/connectrpc/connect-es/blob/main/packages/connect/src/promise-client.ts)

## 6. 구현 검증 기준

| 검증 | 통과 조건 |
| --- | --- |
| 타입 검사 | 동일한 `./math.go` import에서 `await Add(10, 20)`의 결과가 `number`로 검사된다. 문자열 인자, 누락된 인자와 존재하지 않는 export를 `tsc`가 거절한다. Go 시그니처 변경이 다음 검사에 반영된다. |
| 네이티브 실행 | JS 래퍼가 컴파일된 Go의 `Add`를 호출해 `30`을 받는다. 같은 패키지의 다른 파일에 정의된 헬퍼와 Go 표준 라이브러리 또는 외부 모듈을 호출하는 예제로 빌드 경계를 확인한다. 분수·범위 초과 `int32`를 거절하고 `(T, error)`를 Promise rejection으로 변환한다. |
| 빌드·프로세스 | 동시 첫 호출이 하나의 빌드·기동을 공유한다. Go 함수 본문과 `go:embed` 입력 변경이 실행에 반영된다. 빌드 오류와 실행 중 자식 종료가 호출자에게 전달되며 부모 종료 후 자식이 남지 않는다. |
| 전송 비용 | 같은 Go 함수, 타입 규칙 및 요청 크기로 비교한다. 소규모 `Add`와 대표 크기의 데이터 반환을 사용한다. 캐시 없는 빌드, 캐시가 있는 빌드, 프로세스 기동, 재사용 연결에서의 호출을 따로 측정한다. 직렬·동시 호출의 p50/p95, 생성 단계 수와 의존성, 바이너리 크기를 기록한다. |

이 작업에서 Windows의 Node.js v26.13.0으로 `.mts`의 `./math.go` 직접 import를 검증했다. preload가 없을 때 `ERR_UNKNOWN_FILE_EXTENSION`이 발생했고, preload의 `load` 훅이 JavaScript 스텁을 반환할 때 `await Add(10, 20)`이 `30`을 출력했다. 작업 폴더는 비어 있었고 로컬 `go`와 TypeScript 7.1 RC를 사용할 수 없었다. npm 레지스트리 DNS 조회도 실패했다. Content Mapper 자체의 `tsc` 통과, Go 네이티브 실행 및 브리지 지연은 이번 검토에서 실측하지 않았다.
