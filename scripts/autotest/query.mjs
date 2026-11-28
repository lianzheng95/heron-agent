import { DatabaseSync } from "node:sqlite";

const [file, ...sql] = process.argv.slice(2);
const db = new DatabaseSync(file, { readOnly: true });
for (const statement of sql) {
  console.log(JSON.stringify(db.prepare(statement).all(), null, 1));
}
