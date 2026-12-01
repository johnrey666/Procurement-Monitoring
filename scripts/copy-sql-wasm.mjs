import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(projectRoot, "node_modules/sql.js/dist/sql-wasm.wasm");
const destinationDirectory = resolve(projectRoot, "public/sql");

mkdirSync(destinationDirectory, { recursive: true });
copyFileSync(source, resolve(destinationDirectory, "sql-wasm.wasm"));
