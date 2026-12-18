# Call Go from TypeScript

You'll need Node.js 24.13.1 or later, Go 1.26 or later with cgo enabled,
and a C compiler. Use Linux x64 with glibc 2.28 or later, macOS arm64 or Windows x64.
On Windows, use a cgo-compatible compiler such as MinGW-w64 GCC.

## Add the mapper to your project

Run the commands from your project root. If you're starting in an empty
folder, create the Node package and Go module first:

```sh
npm init -y
npm pkg set type=module
go mod init example.com/app
```

In an existing project, use your own Go module and make sure the Node
package uses ESM (`"type": "module"` in `package.json`). If you don't have
`go.mod` yet, run `go mod init` with your module path.

```sh
npm install go-content-mapper
npm install -D typescript@7.1.1-rc @types/node@24
```

Keep optional dependencies enabled. npm uses them to install the Go
analyzer and native addon for your platform. Select the workspace version
of TypeScript in your editor.

Add `contentMappers` at the top level of the TypeScript config that
includes the file importing Go, not inside `compilerOptions`. If your
root config only references other projects, edit the app's config instead.
For a new project, save this as `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2024",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"],
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

If you're adding Go to an existing app, keep your source layout. Import a
function from its `.go` file in a TypeScript entry already covered by your
config. Use that entry in the Node command below instead of `src/main.ts`.
If the app uses `tsconfig.app.json`, check it explicitly with
`npx tsc -p tsconfig.app.json --noEmit --runExternalCode`.

## Try the greeting in a new project

Create `src/main.go`:

```go
package greeting

func Greet() string {
	return "Hello Go (feat: TypeScript)"
}
```

Save this as `src/main.ts`. Import from the file that declares `Greet`,
even if it calls helpers in other files in the same Go package.

```ts
import { Greet } from "./main.go";

const message = await Greet();
console.log(message);
```

TypeScript infers `message` as `string`. To check the call, let TypeScript
run the mapper with `--runExternalCode`. Only do this for packages you trust.
Then preload the mapper so Node can import `.go` files:

```sh
npx tsc --noEmit --runExternalCode
node --import go-content-mapper/register src/main.ts
```

The type check should finish without errors. Node prints `Hello Go (feat: TypeScript)`.
The first call builds a Go worker, so it can take longer than later calls
in the same process.

[Try a long-running Node server](node.md), [use Vite SSR](integrations/vite.md)
or [build for production](deployment.md).
