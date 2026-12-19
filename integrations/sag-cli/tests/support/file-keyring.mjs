// Test preloader. The CLI child runs in a private temporary working directory.
import fs from "node:fs";
import { register } from "node:module";

export class Entry {
  constructor(service, key) { this.key = JSON.stringify([service, key]); }
  read() { return fs.existsSync("keys.json") ? JSON.parse(fs.readFileSync("keys.json", "utf8")) : {}; }
  getPassword() { return this.read()[this.key] ?? null; }
  setPassword(value) {
    if (value.includes("sag_local_")) process.exit(91);
    fs.writeFileSync("keys.json", JSON.stringify({ ...this.read(), [this.key]: value }), { mode: 0o600 });
  }
  deletePassword() {
    const entries = this.read();
    const removed = delete entries[this.key];
    fs.writeFileSync("keys.json", JSON.stringify(entries));
    return removed;
  }
}

const loader = `export function resolve(name, context, next) {
  return name === "@napi-rs/keyring" ? { shortCircuit: true, url: ${JSON.stringify(import.meta.url)} }
    : next(name, context);
}`;
register("data:text/javascript," + encodeURIComponent(loader));
