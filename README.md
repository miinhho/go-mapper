# Go Content Mapper

Import Go functions directly from TypeScript in a Node.js ESM application.
TypeScript infers the function signatures from Go. A local Go process runs
the calls.

## Resize an image

Read a photo in Node.js and use Go's [imaging](https://pkg.go.dev/github.com/disintegration/imaging)
package to fit it within 800 × 600 pixels while preserving its aspect ratio.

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

Pass the Node.js `Buffer` directly to Go as `[]byte`. TypeScript infers
`thumbnail` as `Uint8Array | null` because a Go slice can be nil. If decoding
or encoding fails, the Go error rejects the promise.

## Try it

Use Node.js 24.13.1 or later, Go 1.26 or later and a C compiler for cgo.
Copy [the basic template](template/basic/) into a new directory and run

```sh
npm install
npm run check
npm start
```

The template prints `Hello Go (feat: TypeScript)`. To try the image example,
add `image/resize.go` and replace `main.ts` with the code above. Place
`photo.jpg` next to `main.ts`, then run

```sh
go get github.com/disintegration/imaging
npm run check
npm start
```

Open `thumbnail.jpg` in the same directory to see the result.

## Guides

- [Add the mapper to an existing Node.js project](docs/node.md#set-up-a-project)
- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
