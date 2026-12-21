// Process-wide state that must outlive hot reloads. Modules are re-imported when code changes (src/stamp.js), so a
// module-level variable is lost on reload. Anything that has to live as long as the process hangs off this object.
export const state = (globalThis.__aid ??= {
  db: new Map(),        // file name -> DatabaseSync (src/db.js)
  stmts: new WeakMap(), // DatabaseSync -> Map(sql -> prepared statement)
  memo: new Map(),      // name -> { key, at, value } (src/memo.js)
  tags: new WeakMap(),  // cached value -> the key it was built under
  diag: { timings: new Map(), loop: null, since: Date.now() },
});
