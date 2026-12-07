import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parse, type ParseError } from "jsonc-parser/lib/esm/main.js"
import { PKG_NAME } from "./core.ts"

const EXACT_VERSION = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i

export function configHasVersionPin(text: string): boolean {
  const errors: ParseError[] = []
  const config = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !config || typeof config !== "object") return false

  for (const entries of [config.plugin, config.plugins]) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      const spec = Array.isArray(entry)
        ? entry[0]
        : typeof entry === "object" && entry !== null
          ? entry.package
          : entry
      if (typeof spec !== "string" || !spec.startsWith(`${PKG_NAME}@`)) continue
      if (EXACT_VERSION.test(spec.slice(PKG_NAME.length + 1))) return true
    }
  }
  return false
}

// The update kit can modify user config or invoke a global CLI update even
// when the instance was loaded from a project config. Treat a pin in any
// applicable scope as an opt-out; never try to resolve away explicit pins.
export function hasVersionPin(directory: string): boolean {
  const env = process.env
  if (env.OPENCODE_CONFIG_CONTENT && configHasVersionPin(env.OPENCODE_CONFIG_CONTENT)) {
    return true
  }

  const candidates = new Set<string>()
  const add = (dir: string) => {
    candidates.add(path.join(dir, "opencode.json"))
    candidates.add(path.join(dir, "opencode.jsonc"))
  }

  if (env.OPENCODE_CONFIG) candidates.add(path.resolve(env.OPENCODE_CONFIG))
  if (env.OPENCODE_CONFIG_DIR) add(env.OPENCODE_CONFIG_DIR)
  const globalDir = path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opencode")
  add(globalDir)
  candidates.add(path.join(globalDir, "config.json"))
  const systemDir = ({ linux: "/etc/opencode", darwin: "/Library/Application Support/opencode", win32: path.join(env.ProgramData || "C:\\ProgramData", "opencode") } as Record<string, string>)[process.platform]
  if (env.OPENCODE_SYSTEM_CONFIG_DIR) add(env.OPENCODE_SYSTEM_CONFIG_DIR)
  else if (systemDir) add(systemDir)

  if (!/^(?:1|true)$/i.test(env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "")) {
    for (let dir = path.resolve(directory); ; dir = path.dirname(dir)) {
      add(dir)
      add(path.join(dir, ".opencode"))
      if (path.dirname(dir) === dir) break
    }
  }

  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile() && configHasVersionPin(fs.readFileSync(file, "utf8"))) {
        return true
      }
    } catch {
      // Optional config file, or not readable in this environment.
    }
  }
  return false
}
