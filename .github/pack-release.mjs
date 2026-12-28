// Both download names must identify the exact same package.
import {execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {mkdirSync, readFileSync, writeFileSync} from "node:fs"
import {join} from "node:path"
import assert from "node:assert/strict"

const {name, version} = JSON.parse(readFileSync("package.json", "utf8"))
assert.equal(name, "dsh-context-router")
assert.match(version, /^\d+\.\d+\.\d+$/)
const out = join("release", "v" + version)
mkdirSync(out, {recursive: true})
const [pkg] = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, "pack", "--ignore-scripts", "--json", "--pack-destination", out
], {encoding: "utf8", windowsHide: true}))
const filename = `${name}-${version}.tgz`
assert.equal(pkg.filename, filename)
const bytes = readFileSync(join(out, filename))
const sha = createHash("sha256").update(bytes).digest("hex")
const alias = name + ".tgz"
writeFileSync(join(out, alias), bytes)
writeFileSync(join(out, "SHA256SUMS"), [filename, alias].map(f => sha + "  " + f + "\n").join(""))
console.log(out, sha)
