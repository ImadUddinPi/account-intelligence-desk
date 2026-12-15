import { configProblems } from "../src/config-check.js";
const p = configProblems();
for (const x of p) console.log((x.level === "bad" ? "✖ " : "● ") + x.text);
console.log(p.length ? "" : "config ok");
process.exit(p.some((x) => x.level === "bad") ? 1 : 0);
