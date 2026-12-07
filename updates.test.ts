import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { configHasVersionPin } from "./updates.ts"

test("recognizes exact version pins in supported JSONC plugin entry forms", () => {
  expect(configHasVersionPin('{ "plugin": ["opencode-see-image@1.5.0"] }')).toBe(true)
  expect(configHasVersionPin(`{
    // A v2 tuple can carry options.
    "plugins": [["opencode-see-image@1.5.0-beta.1+build.2", { "auto": true }],],
  }`)).toBe(true)
  expect(configHasVersionPin('{"plugins":[{"package":"opencode-see-image@1.5.0"}]}')).toBe(true)
})

test("ignores ranges, tags, options, comments and other packages", () => {
  expect(configHasVersionPin(`{
    // "plugin": ["opencode-see-image@1.5.0"],
    "plugins": [
      "opencode-see-image", "opencode-see-image@latest",
      "opencode-see-image@^1.5.0", "opencode-see-image@1.5",
      "other-opencode-see-image@1.5.0",
      ["another-plugin", {"package":"opencode-see-image@1.5.0"}]
    ]
  }`)).toBe(false)
  expect(configHasVersionPin('{ "plugin": [')).toBe(false)
})

const entry = fileURLToPath(new URL("./index.ts", import.meta.url))

for (const runtime of ["v1", "v2"]) {
  for (const scope of ["global", "project", "explicit", "inline", "unpinned"]) {
    test(`${runtime} entry point: ${scope} config`, async () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "see-image-update-"))
      try {
        const cwd = path.join(home, "project", "nested")
        const global = path.join(home, "config", "opencode")
        const explicit = path.join(home, "custom.jsonc")
        const project = path.join(home, "project", ".opencode")
        fs.mkdirSync(cwd, { recursive: true })
        fs.mkdirSync(global, { recursive: true })
        fs.mkdirSync(project)
        const config = '{ "plugin": ["opencode-see-image@1.5.0",], }'
        const env = {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: path.join(home, "config"),
          OPENCODE_CONFIG: scope === "explicit" ? explicit : "",
          OPENCODE_CONFIG_DIR: "",
          OPENCODE_SYSTEM_CONFIG_DIR: path.join(home, "no-system-config"),
          OPENCODE_CONFIG_CONTENT: scope === "inline" ? config : "",
          OPENCODE_DISABLE_PROJECT_CONFIG: "",
        }
        const filename = scope === "global" || scope === "unpinned"
          ? path.join(global, "opencode.jsonc")
          : scope === "project" ? path.join(project, "opencode.jsonc")
          : scope === "explicit" ? explicit : undefined
        const before = scope === "unpinned" ? '{"plugin":["opencode-see-image"]}' : config
        if (filename) fs.writeFileSync(filename, before)
        const child = Bun.spawn({
          cmd: [process.execPath, "-e", `
            let requests = 0
            globalThis.fetch = async () => {
              requests++
              return Response.json({version: "1.5.0"})
            }
            const { default: plugin } = await import(${JSON.stringify(entry)})
            if (${JSON.stringify(runtime)} === "v1") {
              await plugin.server({ directory: process.cwd(), client: {} })
            } else {
              await plugin.setup({ location: { directory: process.cwd() } })
            }
            console.log("update-checks:" + requests)
          `],
          cwd,
          env,
          stdout: "pipe",
          stderr: "inherit",
        })
        const output = await new Response(child.stdout).text()
        expect(await child.exited).toBe(0)
        expect(output).toContain(`update-checks:${scope === "unpinned" ? 1 : 0}`)
        if (filename) expect(fs.readFileSync(filename, "utf8")).toBe(before)
      } finally {
        fs.rmSync(home, { recursive: true, force: true })
      }
    })
  }
}
