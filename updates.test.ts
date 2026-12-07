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

const entry = process.env.SEE_IMAGE_TEST_ENTRY ?? fileURLToPath(new URL("./index.ts", import.meta.url))
const executable = process.env.SEE_IMAGE_TEST_RUNTIME ?? process.execPath
const projectID = "test-project"
const latest = "999.0.0"
const pinned = '{ "plugin": ["opencode-see-image@1.5.0",], }'
const unpinned = '{"plugin":["opencode-see-image"]}'

for (const runtime of ["v1", "v2"]) {
  const scopes = ["global", "project", "explicit", "inline", "unpinned", "custom-global", "old-global"]
  if (runtime === "v2") scopes.push("overlay", "custom-overlay", "disabled-overlay", "other-overlay")
  for (const scope of scopes) {
    test(`${runtime} entry point: ${scope} config`, async () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "see-image-update-"))
      try {
        const cwd = path.join(home, "project", "nested")
        const global = path.join(home, "config", "opencode")
        const custom = path.join(home, "custom-global")
        const explicit = path.join(home, "custom.jsonc")
        const project = path.join(home, "project", ".opencode")
        const useCustom = ["custom-global", "old-global", "custom-overlay"].includes(scope)
        const shouldUpdate = ["unpinned", "disabled-overlay", "other-overlay"].includes(scope)
        const overlayBase = useCustom ? custom : global
        const overlayID = scope === "other-overlay" ? "another-project" : projectID
        const binaryDir = path.join(home, "bin")
        const windows = process.platform === "win32"
        const cli = path.join(binaryDir, windows ? "opencode2.cmd" : "opencode2")
        const cliLog = path.join(home, "cli.log")
        fs.mkdirSync(cwd, { recursive: true })
        fs.mkdirSync(binaryDir, { recursive: true })
        fs.writeFileSync(cli, windows
          ? '@echo off\r\necho %*>"%SEE_IMAGE_CLI_LOG%"\r\necho Updated\r\n'
          : '#!/bin/sh\nprintf "%s\\n" "$*" > "$SEE_IMAGE_CLI_LOG"\nprintf "Updated\\n"\n',
          { mode: 0o755 })
        const env = {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: path.join(home, "config"),
          OPENCODE_CONFIG: scope === "explicit" ? explicit : "",
          OPENCODE_SYSTEM_CONFIG_DIR: path.join(home, "no-system-config"),
          OPENCODE_CONFIG_CONTENT: scope === "inline" ? pinned : "",
          OPENCODE_DISABLE_PROJECT_CONFIG: "",
          OPENCODE_FLAGS: scope === "disabled-overlay" ? "-project_overlay" : "",
          OPENCODE_BIN: cli,
          OPENCODE_CLIENT: "test",
          PATH: binaryDir,
          SEE_IMAGE_CLI_LOG: cliLog,
        }
        if (useCustom) env.OPENCODE_CONFIG_DIR = custom
        else delete env.OPENCODE_CONFIG_DIR
        const files = new Map<string, string>()
        if (scope === "global" || scope === "old-global") files.set(path.join(global, "opencode.jsonc"), pinned)
        if (scope === "unpinned") files.set(path.join(global, "opencode.jsonc"), unpinned)
        if (scope === "project") files.set(path.join(project, "opencode.jsonc"), pinned)
        if (scope === "explicit") files.set(explicit, pinned)
        if (scope === "custom-global") files.set(path.join(custom, "opencode.jsonc"), pinned)
        if (scope === "old-global") files.set(path.join(custom, "opencode.json"), unpinned)
        if (scope.endsWith("overlay")) {
          files.set(path.join(overlayBase, "opencode.json"), JSON.stringify({
            plugin: ["opencode-see-image"],
            experimental: { project_overlay: scope !== "disabled-overlay" },
          }))
          files.set(path.join(overlayBase, "project", overlayID, "opencode.jsonc"), pinned)
        }
        for (const [file, content] of files) {
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, content)
        }
        const child = Bun.spawn({
          cmd: [executable, "-e", `
            import fs from "node:fs"
            import { setTimeout } from "node:timers/promises"
            let requests = 0
            globalThis.fetch = async () => {
              requests++
              return Response.json({version: ${JSON.stringify(latest)}})
            }
            const { default: plugin } = await import(${JSON.stringify(entry)})
            if (${JSON.stringify(runtime)} === "v1") {
              await plugin.server({ directory: process.cwd(), client: {} })
            } else {
              await plugin.setup({ location: {
                directory: process.cwd(), project: { id: ${JSON.stringify(projectID)} },
              } })
            }
            if (requests) {
              for (let attempt = 0; attempt < 100 && !fs.existsSync(process.env.SEE_IMAGE_CLI_LOG); attempt++) {
                await setTimeout(10)
              }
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
        expect(output).toContain(`update-checks:${shouldUpdate ? 1 : 0}`)
        const command = fs.existsSync(cliLog) ? fs.readFileSync(cliLog, "utf8").trim() : ""
        const expected = runtime === "v1"
          ? `plugin opencode-see-image@${latest} --force --global`
          : "plugin update opencode-see-image"
        expect(command).toBe(shouldUpdate ? expected : "")
        for (const [file, content] of files) expect(fs.readFileSync(file, "utf8")).toBe(content)
      } finally {
        fs.rmSync(home, { recursive: true, force: true })
      }
    })
  }
}
