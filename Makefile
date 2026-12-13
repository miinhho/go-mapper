.DEFAULT_GOAL := verify

.PHONY: verify build check test test-go test-types race lint lint-arch fmt bench bench-go bench-ts bench-integration bench-compare

verify build check test lint:
	npm run $@

test-go:
	npm run test:go

test-types: build
	npm run test:types

race:
	go test -race ./internal/binding ./internal/codec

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
