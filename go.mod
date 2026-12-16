module github.com/miinhho/go-mapper

go 1.26.0

require (
	github.com/fsnotify/fsnotify v1.9.0
	github.com/miinhho/go-mapper/internal/runtime v0.0.0
	golang.org/x/mod v0.43.0
	golang.org/x/tools v0.53.0
	google.golang.org/protobuf v1.36.11
	pgregory.net/rapid v1.3.0
)

require (
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/sys v0.50.0 // indirect
)

replace github.com/miinhho/go-mapper/internal/runtime => ./internal/runtime
