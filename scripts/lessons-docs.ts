// npm run docs:lessons: writes docs/lessons/ from the lesson steps.
import { TEST_ROOT } from "../src/ui/testenv.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { lessonDocs } = await import("../src/ui/lessons/docs.ts");
const dir = join(import.meta.dirname, "..", "docs", "lessons");
mkdirSync(dir, { recursive: true });
for (const [name, text] of lessonDocs()) writeFileSync(join(dir, name), text);
rmSync(TEST_ROOT, { recursive: true, force: true });
console.log(`wrote ${lessonDocs().size} files to docs/lessons/`);
