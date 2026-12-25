import { build } from "vite";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { publish, type Files } from "./previewAssets.ts";

const result = await build({
  build: { write: false, emptyOutDir: false, copyPublicDir: false },
});
const files: Files = new Map();
for (const part of Array.isArray(result) ? result : [result]) {
  if (!("output" in part)) throw Error("Expected a production build");
  for (const item of part.output) {
    const content = item.type === "asset" ? item.source : item.code;
    if (files.has(item.fileName))
      throw Error("Duplicate output " + item.fileName);
    files.set(
      item.fileName,
      typeof content === "string" ? Buffer.from(content) : content,
    );
  }
}
for (const dir of ["dist", "dist/assets"]) {
  if (!existsSync(dir)) mkdirSync(dir);
  if (!lstatSync(dir).isDirectory()) throw Error("Expected directory " + dir);
}
const journal = "dist/.preview.sqlite";
if (existsSync(journal) && !lstatSync(journal).isFile())
  throw Error("Invalid build journal");
const db = new DatabaseSync(journal);
try {
  publish(db, files, {
    read(name) {
      const path = "dist/" + name;
      if (!existsSync(path)) return;
      if (!lstatSync(path).isFile()) throw Error("Invalid build path " + name);
      return readFileSync(path);
    },
    replace(name, data) {
      const tmp = "dist/.pending-" + randomUUID();
      try {
        writeFileSync(tmp, data, { flag: "wx", flush: true });
        renameSync(tmp, "dist/" + name);
      } finally {
        if (existsSync(tmp)) unlinkSync(tmp);
      }
    },
    expire(name) {
      unlinkSync("dist/" + name);
    },
  });
  console.log("Preview ready · " + files.size + " files");
} finally {
  db.close();
}
