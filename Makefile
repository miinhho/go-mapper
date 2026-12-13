.DEFAULT_GOAL := verify

.PHONY: verify build check test test-go test-types race lint lint-arch fmt bench bench-go bench-calls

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

bench: bench-go bench-calls

bench-go:
	go test ./bench -run=^$$ -bench=. -benchmem

bench-calls:
	npm run bench
