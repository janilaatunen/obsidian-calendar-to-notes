import { readFileSync, writeFileSync } from "fs";

// Run by `npm version`: copies the new version to manifest.json and versions.json
const version = process.env.npm_package_version;
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

const manifest = read("manifest.json");
write("manifest.json", { ...manifest, version });
write("versions.json", { ...read("versions.json"), [version]: manifest.minAppVersion });
