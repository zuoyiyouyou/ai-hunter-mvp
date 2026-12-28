const db = new (require("node:sqlite").DatabaseSync)("file:/opt/ai-hunter/ai-hunter-mvp/data/ai-hunter.db");
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log(tables.map(t => t.name).join("\n"));
