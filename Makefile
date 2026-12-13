.DEFAULT_GOAL := verify

.PHONY: build-release pack

build-release:
	npm run build:release

pack: build-release
	npm run pack:verify

.PHONY: test-unit test-e2e stress stress-concurrency stress-memory stress-lifecycle stress-recovery stress-deadlines

.PHONY: verify build check test test-go test-types race lint lint-arch fmt bench bench-go bench-ts bench-integration bench-compare

verify build check test lint:
	npm run $@

test-go:
	npm run test:go

test-unit: build
	npm run test:unit

test-types: build
	npm run check
	npm run test:types

test-e2e: build
	npm run test:e2e

stress: build
	node --expose-gc stress/run.ts

stress-concurrency stress-memory stress-lifecycle stress-recovery stress-deadlines: build
	node --expose-gc stress/run.ts $(patsubst stress-%,%,$@)

race:
	go test -race ./internal/binding ./internal/codec ./internal/worker

lint-arch:
	npm run lint:arch

fmt:
	npm run format

bench:
	npm run bench

bench-go:
	node bench/run.ts go

bench-ts bench-integration: build
	node bench/run.ts $(patsubst bench-%,%,$@)

bench-compare:
	node bench/run.ts compare "$(BASE)" "$(CURRENT)"

.PHONY: bench-snapshot bench-pair
bench-snapshot: build
	node bench/pair.ts snapshot

bench-pair: build
	node bench/pair.ts compare "$(BASE)" "$(CURRENT)"

.PHONY: build-shm test-shm bench-shm stress-shm
build-shm: build
	node native/shm/build.ts
	node native/shm/check.ts

test-shm: build-shm
	npm run test:shm

stress-shm: build-shm
	node native/shm/run.ts stress

bench-shm: build-shm
	node bench/messaging.ts
