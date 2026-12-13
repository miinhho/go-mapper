# Go Content Mapper

Import Go functions directly from TypeScript in Node.js with automatic
type inference and native Go execution.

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

## Try it

Use Node.js 24.13.1 or later, Go 1.26 or later and a C compiler for cgo.
Copy [the basic template](template/basic/) into a new directory and run

```sh
npm install
npm run check
npm start
```

The template prints `Hello Go (feat: TypeScript)`.

## Guides

- [Add the mapper to an existing Node.js project](docs/node.md#set-up-a-project)
- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
