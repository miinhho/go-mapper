# Go Content Mapper

Import a Go function into TypeScript and call it with `await`.
TypeScript infers the argument and return types from the Go source. Node.js
runs the compiled Go code in a local worker.

```ts
import { Greet } from "./main.go";

const message = await Greet();
console.log(message);
```

## Try it

For local development, use Node.js 24.13.1 or later, Go 1.26 or later
with cgo support, and a C compiler. Copy the contents of the
[basic template](template/basic/) into a new directory. From that directory,
install the dependencies, check the types and run the example.

```sh
npm install
npm run check
npm start
```

The template imports `Greet` from `main.go` and prints
`Hello Go (feat: TypeScript)`.

## Installation

In an existing Node.js project, set `"type": "module"` in `package.json`.
Install the mapper and the TypeScript version it supports. Keep optional
dependencies enabled so npm can install the native package for your platform.

```sh
npm install go-content-mapper@beta
npm install -D typescript@7.1.1-rc @types/node@24
```

Add `contentMappers` at the top level of `tsconfig.json`, alongside
`compilerOptions`.

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2024",
    "types": ["node"]
  },
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

Use your existing Go module or run `go mod init example.com/app` at the
project root. For a project with source files under `src/`, see the
[Node.js guide](docs/node.md#check-types-and-run-locally).

## Resize an image

This example passes a Node.js buffer to Go as a byte slice. Go scales the
image to fit within 800 × 600 pixels and returns the JPEG bytes. If decoding
or encoding fails, the Go error rejects the promise.

```ts
// main.ts
import { readFile, writeFile } from "node:fs/promises";
import { Resize } from "./image/resize.go";

const image = await readFile("photo.jpg");
const thumbnail = await Resize(image, 800, 600);

if (thumbnail) {
  await writeFile("thumbnail.jpg", thumbnail);
}
```

```go
// image/resize.go
package image

import (
	"bytes"

	"github.com/disintegration/imaging"
)

func Resize(data []byte, width, height int32) ([]byte, error) {
	src, err := imaging.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}

	dst := imaging.Fit(src, int(width), int(height), imaging.Lanczos)

	var buf bytes.Buffer
	err = imaging.Encode(&buf, dst, imaging.JPEG)
	return buf.Bytes(), err
}
```

Save the two files at the paths shown above and place `photo.jpg` in the
project root. Install the Go image library, then check and run the example
from that directory. Use `--runExternalCode` only with packages you trust.

```sh
go get github.com/disintegration/imaging
npx tsc --noEmit --runExternalCode
node --import go-content-mapper/register main.ts
```

Open `thumbnail.jpg` to see the result.

## Guides

- [Add the mapper to an existing Node.js project](docs/node.md#set-up-a-project)
- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
